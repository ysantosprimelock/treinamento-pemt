<div align="center">

<img src="public/logo-kimtech.png" alt="Kimtech" height="48" />

# Treinamento PEMT

**App de campo para registrar treinamentos de operadores de Plataforma Elevatória Móvel de Trabalho (PEMT):<br/>turma, prova, fotos da prática, assinaturas e lista de presença — com ou sem internet, em qualquer aparelho.**

![Versão](https://img.shields.io/badge/versão-7.1-FD6901)
![PWA](https://img.shields.io/badge/PWA-instalável-14161A)
![React](https://img.shields.io/badge/React-18-61DAFB?logo=react&logoColor=white)
![Supabase](https://img.shields.io/badge/Supabase-Postgres%20%2B%20Storage-3ECF8E?logo=supabase&logoColor=white)
![Acessibilidade](https://img.shields.io/badge/contraste-WCAG%202.2%20AA-157A43)

[Produção](https://treinamento.kimtechmanutencao.com.br) · [Painel admin](https://treinamento.kimtechmanutencao.com.br/admin/) · [Guia de instalação](LEIAME.md) · [Sincronização](docs/SINCRONIZACAO.md)

</div>

---

| Entrar | Início | Treinamento | Assinatura |
|:---:|:---:|:---:|:---:|
| <img src="docs/img/login.png" width="190" alt="Tela de login" /> | <img src="docs/img/inicio.png" width="190" alt="Tela inicial com resumo, agenda e sincronização" /> | <img src="docs/img/editor.png" width="190" alt="Editor do treinamento com etapas e indicador de nuvem" /> | <img src="docs/img/assinatura.png" width="190" alt="Assinatura do operador em diálogo de vidro" /> |

<sub>Capturas com dados fictícios.</sub>

## Visão geral

O instrutor conduz o treinamento em cinco etapas — **Turma → Operadores → Prova → Fotos → Assinaturas** — e o app gera a lista de presença e os comprovantes de prova em PDF, envia tudo ao Supabase e liga o registro ao agendamento feito pelo escritório.

Foi feito para o pátio de obra: funciona sem internet, salva a cada toque, aguenta queda de sinal no meio do envio e não duplica registros.

## Recursos

| | |
|---|---|
| **Funciona sem internet** | Tudo é gravado no aparelho (IndexedDB, gravação durável) e enviado quando a conexão volta, com novas tentativas e intervalo crescente. |
| **Continua em outro aparelho** *(v7)* | O treinamento em andamento fica salvo na nuvem com o login do instrutor. Se o celular descarregar, ele entra em outro aparelho e continua de onde parou. Conflitos nunca são resolvidos em silêncio. |
| **Prova pelo QR code** | Cada operador responde no próprio celular, sem instalar nada (com leitura em voz alta), e assina a lista ao terminar. Também há prova em papel, corrigida pela foto da folha. |
| **Documentos em PDF** | Lista de presença com assinaturas e fotos, e comprovante individual da prova — gerados no aparelho. |
| **Agenda e avisos** | O escritório agenda pelo painel; o instrutor recebe notificação push e inicia o treinamento já preenchido. |
| **Painel administrativo** | Agenda, treinamentos realizados (fotos, provas, PDFs), histórico por operador com validade e gestão de instrutores. |
| **Envio idempotente** | O id é gerado no aparelho; o banco aceita o mesmo treinamento várias vezes sem duplicar. |
| **Certificado verificável** *(v7.1)* | Cada certificado traz um QR code e um código. A página pública `…/?v=CÓDIGO` mostra se é válido, vencido ou inexistente, com o CPF mascarado. |
| **Prova documental** *(v7.1)* | Hora e localização de cada foto (com permissão do celular), horário de abertura e finalização na lista de presença e impressão digital (SHA-256) de cada PDF. O painel confere se um PDF recebido é idêntico ao original. |
| **Instrutores sem e-mail** *(v7.1)* | O admin cria o instrutor, gera senha provisória e desativa pelo painel. No 1º acesso o app obriga a criar a senha. Funciona com logins que não têm caixa de e-mail. |
| **Drive, certificados e e-mail** | Google Apps Script ([`apps-script/Codigo.gs`](apps-script/Codigo.gs)) copia tudo para o Drive, gera os certificados pelo modelo do Slides e envia ao cliente. |

## Arquitetura

```mermaid
flowchart LR
  subgraph Aparelho["Aparelho do instrutor (PWA)"]
    UI["React 18<br/>telas e etapas"] --> IDB[("IndexedDB<br/>treinamentos · arquivos · nuvem")]
    IDB --> NUV["nuvem.js<br/>rascunhos entre aparelhos"]
    IDB --> SYNC["sync.js<br/>fila de envio final"]
    SW["Service worker<br/>offline + push"]
  end
  subgraph Supabase
    AUTH["Auth"]
    RPC["Funções SQL<br/>(SECURITY DEFINER)"]
    DB[("Postgres + RLS")]
    ST[("Storage privado<br/>bucket treinamentos")]
    EF["Edge Function<br/>enviar-push"]
  end
  OP["Celular do operador<br/>(link do QR, sem login)"] -->|token de 12 h| RPC
  NUV -->|rascunho_salvar| RPC
  SYNC -->|registrar_treinamento| RPC
  NUV & SYNC -->|fotos, assinaturas, PDFs| ST
  RPC --> DB
  ADM["Painel admin"] --> RPC
  ADM --> EF -->|Web Push| SW
```

**Princípios**

- **O aparelho é a fonte principal.** A nuvem guarda uma cópia do que está em andamento; o registro definitivo só existe depois que o banco confirma.
- **Toda escrita passa por funções do banco.** O app não tem `INSERT`/`UPDATE` direto em nenhuma tabela; as funções validam, autorizam e gravam numa transação.
- **O servidor não confia no aparelho.** A nota da prova é recalculada no banco; os arquivos precisam existir no Storage, dentro da pasta do instrutor.

## Stack

| Camada | Tecnologia |
|---|---|
| Interface | React 18, Vite 5, CSS com tokens de design (sem framework de UI) |
| Offline | IndexedDB, Service Worker, Web Push (VAPID, RFC 8291/8292) |
| Documentos | pdf-lib, qrcode |
| Backend | Supabase: Postgres com RLS, Storage privado, Auth, Edge Functions (Deno) |
| Hospedagem | GitHub Pages via GitHub Actions, domínio próprio |

## Estrutura

```
├── index.html, admin/index.html   # app do instrutor e painel admin
├── public/                        # manifest, ícones, service worker
├── src/
│   ├── App.jsx                    # sessão, sincronização, navegação
│   ├── telas/                     # Login, Início, Editor (5 etapas), ProvaAluno (QR)
│   ├── componentes/               # cabeçalho, ícones, status da nuvem, conflito, assinatura, prova
│   ├── lib/
│   │   ├── db.js                  # IndexedDB (v2: loja "nuvem")
│   │   ├── nuvem.js               # rascunhos entre aparelhos (v7)
│   │   ├── sync.js                # fila de envio final
│   │   ├── pdf.js, provaPdf.js    # lista de presença e comprovantes
│   │   └── leitorFolha.js         # correção da prova em papel pela foto
│   ├── prova/                     # correção da prova
│   └── admin/                     # painel administrativo
├── supabase/
│   ├── 09_agenda_avisos_admin.sql
│   ├── 10_rascunhos_nuvem.sql     # v7
│   ├── functions/enviar-push/
│   └── testes/                    # testes do SQL (PGlite e PostgreSQL)
├── testes/                        # testes do app
└── docs/                          # desenho técnico e imagens
```

## Começando

Requer **Node.js 20+**.

```bash
npm install
npm run dev        # http://localhost:5173 (app) e /admin/ (painel)
npm run build      # gera dist/
```

A configuração fica em [`src/config.js`](src/config.js): URL do projeto Supabase, chave **pública** (anon/publishable) e chave pública VAPID. A chave pública pode ficar no código — quem protege os dados são as regras do banco. **Chaves secretas nunca entram neste repositório.**

## Banco de dados

Rodar no **SQL Editor** do Supabase, na ordem, com o arquivo inteiro. Todos os scripts podem ser executados mais de uma vez.

| Script | Conteúdo |
|---|---|
| `01`–`08` | Esquema base: perfis, treinamentos, participantes, fotos, provas, prova pelo QR, Storage, `registrar_treinamento` |
| [`09_agenda_avisos_admin.sql`](supabase/09_agenda_avisos_admin.sql) | Agenda, inscrições de push e funções do painel |
| [`10_rascunhos_nuvem.sql`](supabase/10_rascunhos_nuvem.sql) | Treinamentos em andamento na nuvem + correções de segurança |
| [`11_evidencias_verificacao.sql`](supabase/11_evidencias_verificacao.sql) | Prova documental, códigos de verificação, página pública do certificado e conferência de PDFs |

> **Pendência conhecida:** os scripts `01`–`08` não estão neste repositório. Para recriar o banco do zero (outro cliente, ambiente de testes), exporte o esquema atual com `pg_dump --schema-only` e versione-o em `supabase/`. As funções de produção estão espelhadas em [`supabase/testes/funcoes-producao.sql`](supabase/testes/funcoes-producao.sql) apenas para os testes.

Edge Functions (Supabase → Edge Functions → Deploy a new function → editor):

| Função | Para quê | Segredos |
|---|---|---|
| `enviar-push` | Avisos no celular | `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` |
| `gerenciar-instrutor` *(v7.1)* | Criar instrutor, senha provisória, ativar/desativar | nenhum novo (usa a chave de serviço que o Supabase já fornece); `SB_SECRET_KEY` só se as chaves antigas estiverem desligadas |

Apps Script ([`apps-script/Codigo.gs`](apps-script/Codigo.gs)): colar no projeto "Sincronizar Drive - Treinamento PEMT". A chave secreta fica nas Propriedades do script, nunca no código.

## Publicação

Cada `push` na `main` dispara o workflow [`.github/workflows/deploy.yml`](.github/workflows/deploy.yml) (`npm ci` → `vite build` → GitHub Pages). O celular recebe a versão nova na próxima abertura com internet; o service worker troca o cache pela versão (`pemt-v7`).

Passo a passo completo, com Android, Supabase e checklist de teste em campo: **[LEIAME.md](LEIAME.md)**.

## Sincronização entre aparelhos

```mermaid
sequenceDiagram
  participant A as Celular
  participant N as Supabase
  participant B as Computador
  A->>N: rascunho_salvar(versão 0 → 1) + fotos
  B->>N: entra com o mesmo login
  N-->>B: rascunho v1 + arquivos
  B->>N: rascunho_salvar(base 1 → 2)
  A->>N: rascunho_salvar(base 1)
  N-->>A: conflito (v2, "Windows · Edge")
  A->>A: instrutor escolhe a versão
  B->>N: registrar_treinamento
  N->>N: gatilho apaga o rascunho
```

- Grava na nuvem ~3 s após cada alteração; o cabeçalho mostra **"Na nuvem · 14:32"**, **"Salvando…"** ou **"Salvo no aparelho"** (sem internet).
- Controle de concorrência otimista por versão: se dois aparelhos mudarem o mesmo treinamento, o app pergunta qual versão vale.
- Fotos e assinaturas sobem direto para a pasta definitiva; o envio final reaproveita, sem gastar dados de novo.
- Limite honesto: o que foi feito num aparelho **sem internet** só chega à nuvem quando ele volta a se conectar.

Desenho completo, regras e roteiro de validação: **[docs/SINCRONIZACAO.md](docs/SINCRONIZACAO.md)**.

## Segurança

| Camada | Controle |
|---|---|
| Tabelas | RLS em todas; instrutor lê só os próprios dados, admin lê tudo; sem escrita direta |
| Funções | `SECURITY DEFINER` com `search_path` vazio; cada uma confere sessão, perfil ativo e dono; fechadas para `anon`, exceto as 4 da prova pelo QR |
| Prova pelo QR | Token aleatório (122 bits, `gen_random_uuid`) com validade de 12 h; devolve só o primeiro nome; assinatura do operador não pode ser sobrescrita *(v7)* |
| Storage | Bucket privado, 5 MB, só JPG/PNG/PDF; cada instrutor só acessa a própria pasta; arquivos travados depois do registro *(v7)* |
| Links | URLs assinadas de 1 h no painel |
| Segredos | Chave `service_role` e VAPID privada só nos segredos do Supabase |

Revisão de 26/11/2026 (permissões, RLS e Storage conferidos no banco de produção) e decisões pendentes: ver a seção 6 de [docs/SINCRONIZACAO.md](docs/SINCRONIZACAO.md).
Encontrou uma vulnerabilidade? Fale diretamente com a Kimtech em vez de abrir uma *issue* pública.

## Testes

```bash
npm run test:tudo     # app + banco (PGlite) + push
npm run test:nuvem    # sincronização entre dois aparelhos simulados
npm run test:sql      # SQL 10 e 11 em PostgreSQL real (requer Postgres 15+ local; ver o script)
```

| Suíte | O que cobre |
|---|---|
| `sync.test.mjs` | Fila de envio: queda de rede, queda no meio, recusa do servidor, sessão expirada, envio duplo, PDFs e provas |
| `nuvem.test.mjs` | Dois aparelhos: criar, baixar, editar, conflito (as duas escolhas), assinatura refeita, editor aberto, finalizar e enviar por outro aparelho, descartar sem internet |
| `rascunhos.test.sql` | SQL 10 em Postgres: versões, conflito, isolamento entre instrutores, `anon`, limite de tamanho, Storage travado após registro, `prova_assinar`, `agenda_vincular` |
| `telas`, `agenda`, `admin` | Telas em jsdom |
| `banco`, `push` | SQL 09 em PGlite; Web Push byte a byte contra a RFC 8291 |
| `evidencias.test.sql` | SQL 11 em Postgres: evidências gravadas uma vez, isolamento, verificação pública sem expor dados internos, vencido/não aprovado, conferência só para admin |
| `instrutor.test.mjs` | Função `gerenciar-instrutor`: só admin, senha provisória, login repetido, desativar/reativar, não se trancar fora |
| `appscript.test.mjs` | Apps Script: QR e código no certificado, plano B sem QR, modelo antigo, hash |

> Os testes usam uma prova fictícia em `../tools/prova-pemt.js`, fora do repositório (o gabarito real não é público).

## Design e acessibilidade

- **Tokens de design** (cor, raio, sombra, tipografia, movimento) em [`src/styles.css`](src/styles.css), com referência nas diretrizes de *materials* da Apple e de cor/estados do Material 3.
- **Vidro com critério:** desfoque só nas camadas que flutuam (cabeçalho, barra de ações, indicador da nuvem, diálogos, painel e login). Cartões de conteúdo são sólidos — leitura sob sol e desempenho em celulares simples.
- **Contraste AA:** texto sobre o laranja da marca é sempre escuro (6,2:1; branco daria 2,9:1).
- Alvos de toque de 44–58 px, foco visível, `prefers-reduced-motion`, `prefers-reduced-transparency`, alto contraste do sistema e alternativa sólida quando o navegador não desfoca.
- Ícones SVG embutidos no estilo [Lucide](https://lucide.dev) (ISC), sem dependência extra.

## Roadmap

- [ ] Versionar o esquema `01`–`08` e criar um projeto Supabase de testes (hoje só há produção)
- [x] Instrutores pelo painel e senha provisória (sem depender de e-mail) *(v7.1)*
- [x] Certificado verificável por QR code *(v7.1)*
- [x] Prova documental: hora/local das fotos, horários do registro e hash dos PDFs *(v7.1)*
- [ ] Painel: treinamentos em andamento (rascunhos na nuvem)
- [ ] Editor da prova no painel
- [ ] Decidir o limite de tentativas da prova pelo QR (hoje 50 por CPF)
- [x] Drive, certificados e e-mail (Apps Script versionado no repositório)
- [ ] Aviso de vencimento do certificado ao cliente (reciclagem)
- [ ] Multiempresa, para comercialização

## Licença

© 2026 Kimtech Manutenção. Todos os direitos reservados. O código é público para hospedagem, mas não é licenciado para uso, cópia ou redistribuição sem autorização.
