# Desenho técnico — Sincronização de treinamentos entre aparelhos

**Versão:** 7 · **Situação:** implementado, aguardando teste em aparelho real
**Escopo:** permitir que o instrutor continue em outro aparelho (celular, tablet ou computador) um treinamento que começou em outro, entrando com o mesmo login.

---

## 1. Problema

Até a versão 6, o treinamento em andamento ("rascunho") ficava só no IndexedDB do aparelho em que foi criado. O servidor só recebia o treinamento depois de **finalizado**, pela função `registrar_treinamento`. Se o celular descarregasse, quebrasse ou ficasse sem internet no meio do treinamento, o instrutor não tinha como continuar em outro aparelho.

## 2. Objetivo e limites

| Objetivo | Como é atendido |
|---|---|
| Continuar em outro aparelho com o mesmo login | O rascunho é copiado para o Supabase alguns segundos após cada alteração e baixado automaticamente nos outros aparelhos do mesmo instrutor |
| Continuar funcionando sem internet | O aparelho continua sendo a fonte principal; a nuvem é uma cópia. Nada no fluxo de campo depende de conexão |
| Nunca perder trabalho em silêncio | Controle de versão no servidor: se duas cópias divergirem, o app pergunta qual manter |
| Não enviar a mesma foto duas vezes | Os arquivos do rascunho já vão para a pasta definitiva do treinamento; o envio final reaproveita |

**Limite que nenhum sistema resolve:** o que foi feito num aparelho **sem internet** só chega à nuvem quando esse aparelho volta a ter conexão. O indicador "Salvo na nuvem às HH:MM" mostra ao instrutor exatamente até onde o trabalho está seguro.

## 3. Modelo de dados (SQL 10)

```
public.rascunhos
  id            uuid  PK      -- o mesmo id do treinamento, gerado no aparelho
  instrutor_id  uuid  FK perfis, default auth.uid()
  dados         jsonb         -- o treinamento como está no aparelho (sem os arquivos)
  versao        int           -- aumenta 1 a cada gravação aceita
  situacao      text          -- 'rascunho' | 'finalizado'
  aparelho      text          -- nome amigável de quem gravou por último (ex.: "Android · Chrome")
  criado_em, atualizado_em
```

- **Leitura:** RLS — o instrutor vê só os próprios rascunhos; o admin vê todos.
- **Escrita:** só pelas funções `rascunho_salvar` e `rascunho_excluir` (sem INSERT/UPDATE/DELETE direto).
- **Limpeza automática:** um gatilho em `treinamentos` apaga o rascunho assim que `registrar_treinamento` grava o treinamento definitivo.
- **Limites:** `dados` até 512 KB; até 50 rascunhos por instrutor.

### `rascunho_salvar(p)` — controle de concorrência otimista

```
entrada: { id, dados, versao_base, situacao, aparelho }

treinamento já registrado?          → { ok: true, ja_enviado: true }
rascunho não existe:
    versao_base = 0                  → cria com versao 1
    versao_base > 0                  → { ok: false, removido: true }   (descartado em outro aparelho)
rascunho de outro instrutor         → erro 42501
versao no servidor = versao_base     → grava, versao + 1 → { ok: true, versao }
versao no servidor ≠ versao_base     → { ok: false, conflito: true, versao, aparelho, atualizado_em }
```

## 4. Arquivos (Storage)

Fotos, assinaturas e fotos da folha de prova sobem **enquanto o rascunho é editado**, para a pasta definitiva do treinamento:

```
treinamentos/<uid>/<id>/fotos/<nome-único>.jpg
treinamentos/<uid>/<id>/assinaturas/<operador>-<revisão>.png
treinamentos/<uid>/<id>/folhas/<nome-único>.jpg
```

- O nome é único por revisão: uma assinatura refeita gera um arquivo novo, e o anterior é apagado.
- `registrar_treinamento` só exige que os caminhos estejam dentro de `<uid>/<id>/fotos/` e `<uid>/<id>/assinaturas/`. Por isso o envio final reaproveita os arquivos sem subir de novo.
- Arquivos que ainda não subiram (por exemplo, rascunho feito todo sem internet) continuam indo no envio final, com o padrão antigo (`fotos/01.jpg`).

### Regras do Storage alteradas

| Regra | Antes | Depois |
|---|---|---|
| Enviar / sobrescrever arquivo | Na própria pasta, a qualquer momento | Na própria pasta, **só enquanto o treinamento não foi registrado** |
| Apagar arquivo | Não permitido | Na própria pasta, só enquanto o treinamento não foi registrado |

A primeira mudança fecha uma falha: antes, um instrutor conseguia substituir fotos e assinaturas de um treinamento já enviado.

## 5. Fluxo no aparelho

Os metadados da nuvem (versão, horário, conflito) ficam num armazenamento separado no IndexedDB (`nuvem`). Isso evita que o editor, ao salvar o treinamento, sobrescreva a versão com um valor antigo.

```
Alteração no editor
  └─ grava no IndexedDB (300 ms)          ← como antes
  └─ agenda envio à nuvem (3 s, com internet)
        ├─ sobe arquivos novos
        ├─ rascunho_salvar(versao_base)
        ├─ apaga do Storage arquivos removidos/refeitos
        └─ indicador: "Salvo na nuvem às 14:32"

Ao abrir o app, voltar à tela, a internet voltar ou a cada minuto
  1. apaga na nuvem rascunhos descartados offline
  2. envia rascunhos com alterações pendentes
  3. lista rascunhos da nuvem (sem os dados pesados)
       ├─ não existe aqui           → baixa dados + arquivos
       ├─ versão maior, aqui limpo  → atualiza
       ├─ versão maior, aqui sujo   → CONFLITO
       └─ sumiu da nuvem            → foi enviado (some daqui) ou descartado (pergunta)
  4. envia a fila de finalizados   ← como antes
```

### Conflito

Banner na tela inicial e no editor:

> **Este treinamento foi alterado em outro aparelho** (Windows · Edge, 14:32).
> [Manter a versão deste aparelho] [Usar a versão da nuvem]

- *Manter deste aparelho* regrava por cima, usando a versão atual da nuvem como base.
- *Usar a da nuvem* baixa a versão do servidor e substitui a local.

### Treinamento finalizado em outro aparelho

Se o aparelho A finaliza o treinamento mas não consegue enviar (sem internet, bateria), o rascunho fica na nuvem como `finalizado`. O aparelho B baixa e coloca na própria fila de envio. Se os dois enviarem, não há duplicidade: `registrar_treinamento` é idempotente, e o envio agora confere antes se o treinamento já existe no servidor.

## 6. Correções de segurança incluídas no SQL 10

| Função | Problema | Correção |
|---|---|---|
| `prova_assinar` | Quem tinha o link do QR e o CPF de um colega podia **trocar a assinatura dele** | A assinatura feita no celular não pode ser sobrescrita; para refazer, o instrutor colhe no aparelho dele |
| `agenda_vincular` | Um instrutor podia marcar como "realizado" o agendamento de outro | Exige que o agendamento seja do próprio instrutor (ou admin) |
| Storage | Arquivos de treinamento enviado podiam ser substituídos | Ver seção 4 |

**Pendente de decisão:** `prova_responder` aceita 50 tentativas por CPF e devolve o número de acertos, o que permite descobrir o gabarito por tentativa e erro. Reduzir o limite muda a experiência da prova; fica para decisão do responsável.

## 7. Como validar

1. Rodar `supabase/10_rascunhos_nuvem.sql` no SQL Editor (pode repetir).
2. Celular A: novo treinamento, preencher turma e 2 operadores, tirar 3 fotos. Conferir "Salvo na nuvem".
3. Computador B: entrar com o mesmo login. O treinamento aparece em "Em andamento" com fotos. Continuar até as assinaturas.
4. Voltar ao celular A: o treinamento está atualizado com o que foi feito em B.
5. **Conflito:** celular A em modo avião, alterar o cliente; em B, alterar o local. Tirar o modo avião em A → o app pergunta qual versão manter.
6. Finalizar em B → enviado; some de A em até 1 minuto.
7. `select id, versao, situacao, aparelho from public.rascunhos;` — vazio depois do envio.
