# App Treinamento PEMT

App instalável (Android/Chrome) para o instrutor registrar a turma, as fotos, os operadores e as assinaturas em campo. Tudo é salvo no celular a cada passo e enviado ao Supabase quando há internet.

Desde a versão 7, o **treinamento em andamento fica salvo na nuvem** com o login do instrutor: se o celular descarregar ou quebrar, ele entra em outro aparelho (celular, tablet ou computador) e continua de onde parou. Detalhes em [docs/SINCRONIZACAO.md](docs/SINCRONIZACAO.md).

Desde a versão 6 há também:

- **Agenda**: o administrador agenda cliente, data, horário, local e instrutor. O instrutor vê em "Agendados para você" na tela inicial e toca em **Iniciar treinamento**: a turma já abre com cliente, local, cidade, UF, e-mails, fabricantes e máquinas preenchidos (os operadores continuam sendo cadastrados em campo). Ao enviar, o agendamento vira "Realizado".
- **Avisos no celular (push)**: o instrutor toca em **Ativar avisos** uma vez; a partir daí recebe notificação quando um treinamento é agendado, alterado ou cancelado para ele.
- **Painel admin** em `<endereço do app>/admin/` (ex.: `https://treinamento.kimtechmanutencao.com.br/admin/`): agenda, treinamentos realizados (fotos, lista de presença com assinaturas, provas com as respostas, comprovantes, PDFs, Drive, todos os dados gravados), histórico por operador (nome ou CPF, com validade de 2 anos) e instrutores. Só entra quem tem `papel = 'admin'` no perfil.

## Arquivos do Supabase (pasta `supabase/`)

| Arquivo | O que é |
|---|---|
| `09_agenda_avisos_admin.sql` | Agenda, inscrições de aviso e funções do painel. Rodar uma vez no SQL Editor (pode repetir sem problema). |
| `12_catalogo_maquinas.sql` | **Versão 7.3.** Cadastro de fabricantes e modelos pelo painel (aba Máquinas). Rodar uma vez (pode repetir). |
| `10_rascunhos_nuvem.sql` | **Versão 7.** Treinamentos em andamento na nuvem (continuar em outro aparelho), regras do Storage que travam arquivos de treinamento já enviado, e correções em `prova_assinar` e `agenda_vincular`. Rodar depois do 09, arquivo inteiro (pode repetir). |
| `functions/enviar-push/index.ts` | Função que envia os avisos. Instalar em Edge Functions com o nome `enviar-push` e os segredos `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` e `VAPID_SUBJECT`. |
| `testes/` | Testes automáticos do SQL e da função (não rodar no Supabase). |

A chave **privada** VAPID e a chave secreta do Supabase nunca vão para este repositório (ele é público).

## Estado dos testes

| O que | Como foi testado | Resultado |
|---|---|---|
| Fila de envio (não perder dados) | Banco local simulado + Supabase falso: queda de rede, queda no meio do envio, recusa do servidor, sessão expirada, app fechado no meio, envio duplo | `npm test` |
| Telas do instrutor | Navegador simulado (jsdom) | `npm run test:telas` |
| Agenda, avisos e service worker | jsdom + banco local simulado; notificação testada no código real do service worker | `npm run test:agenda` |
| Painel admin | jsdom com o acesso ao banco simulado | `npm run test:admin` |
| SQL 09 | PostgreSQL real em memória (PGlite), em duas versões do banco, rodando duas vezes | `npm run test:banco` |
| Sincronização entre aparelhos (v7) | Dois aparelhos simulados, cada um com o seu banco local, contra um Supabase falso: criar, baixar, editar, conflito, assinatura refeita, finalizar e enviar por outro aparelho, descartar sem internet (56 verificações) | `npm run test:nuvem` |
| SQL 12 (cadastro de máquinas) | PostgreSQL real em memória (PGlite), rodando duas vezes, permissões de instrutor x admin (26 verificações) | `npm run test:catalogo` |
| App real sem internet (v7.3) | Build do Vite no Chrome, com o Supabase simulado: abre sem internet, faz um treinamento inteiro, gera a prova para imprimir, envia sozinho quando a internet volta, sinal fraco e sessão vencida (25 verificações) | fora do repositório |
| SQL 10 | PostgreSQL 16 real, com as funções exportadas da produção e rodando o script duas vezes (34 verificações) | `npm run test:sql10` |
| Função de avisos | Exemplo oficial da RFC 8291 (byte a byte), decifrado por biblioteca independente, e execução no Deno | `npm run test:push` |
| Compilação | `vite build` (app + painel) | OK |
| **Celular real + Supabase real** | **Não testado** | Faça os testes do final deste arquivo |

Os testes usam uma prova fictícia em `../tools/prova-pemt.js` (fora do repositório, porque o repositório é público). `npm run test:tudo` roda tudo.

## 1. Chave pública do Supabase

No Supabase: **Project Settings → API Keys**, copie a chave **anon / publishable**. Ela vai em `src/config.js`, na linha `SUPABASE_ANON_KEY` (passo 3).

- A chave pública pode ficar no app: quem protege os dados são as regras do banco.
- A chave **secreta** (service_role / secret) **nunca** vai para o app nem para o GitHub.
- Confira se `SUPABASE_URL` em `src/config.js` é a URL do seu projeto.

## 2. Criar o repositório no GitHub

1. github.com → **New repository**. Nome, por exemplo: `treinamento-pemt`.
2. Visibilidade: no plano gratuito, o GitHub Pages só publica repositório **público** (confira em docs.github.com se isso mudou). O código fica visível, mas não contém segredos.
3. Crie o repositório sem README.

## 3. Enviar os arquivos

1. Na página do repositório: **uploading an existing file**.
2. Arraste **todo o conteúdo** desta pasta (`src`, `public`, `testes`, `.github`, `index.html`, `package.json`, `package-lock.json`, `vite.config.js`, `.gitignore`, `LEIAME.md`). Não envie `node_modules` nem `dist`, se existirem.
3. **Commit changes**.
4. Confira se a pasta `.github/workflows/deploy.yml` aparece no repositório. Se não aparecer (alguns sistemas escondem pastas que começam com ponto): **Add file → Create new file**, nome `.github/workflows/deploy.yml`, cole o conteúdo do arquivo e salve.
5. Abra `src/config.js` no GitHub (ícone de lápis), cole a chave pública no lugar de `COLE_AQUI_A_CHAVE_PUBLICA` e salve (commit).

## 4. Ligar o GitHub Pages

1. **Settings → Pages → Build and deployment → Source: GitHub Actions**.
2. Aba **Actions**: aguarde a execução "Publicar no GitHub Pages" ficar verde (1–3 minutos).
3. O endereço aparece na execução e em Settings → Pages, no formato `https://SEU-USUARIO.github.io/treinamento-pemt/`.

Se a execução falhar, abra-a e copie a mensagem de erro do passo que ficou vermelho.

Cada alteração salva no GitHub publica uma nova versão sozinha. O celular pega a versão nova na próxima vez que abrir o app com internet.

## 5. Ajuste no Supabase

**Authentication → URL Configuration → Site URL**: coloque o endereço do GitHub Pages. Isso não afeta o login por senha, mas deixa os e-mails do Supabase (ex.: redefinição de senha) apontando para o app.

## 6. Instalar no Android

1. Abra o endereço no **Chrome**.
2. Entre com o e-mail e a senha do instrutor.
3. Menu ⋮ → **Instalar app** (ou **Adicionar à tela inicial**).

## 7. Teste obrigatório antes de usar com cliente

Com o instrutor de teste, no celular que vai a campo:

- [ ] Login funciona e o nome do instrutor aparece no topo.
- [ ] Novo treinamento → turma com 2 fabricantes e 2 máquinas → 3 fotos pela câmera → 2 operadores (testar CPF inválido) → 2 assinaturas → **Finalizar e enviar**.
- [ ] Em até 1 minuto o contador volta a 0 e o treinamento aparece em "Enviados".
- [ ] No pgAdmin, os dados chegaram:
  `select cliente, data_treinamento, instrutor_nome, drive_status from public.treinamentos;`
  `select * from public.vw_lista_presenca order by treinamento_id, ordem;`
- [ ] No Supabase → Storage → `treinamentos`: as fotos e assinaturas estão na pasta do instrutor.
- [ ] **Teste sem internet**: modo avião → faça um treinamento completo → ele fica em "Aguardando envio" → feche o app → reabra (ainda em modo avião) → o treinamento continua lá → tire o modo avião → ele é enviado sozinho (ou toque em "Enviar agora").
- [ ] **Queda no meio**: com fotos grandes, ative o modo avião durante o envio → depois desative → envio conclui sem duplicar (confira no pgAdmin que existe só 1 registro).
- [ ] Fechar o app no meio de um treinamento e reabrir: os dados digitados, fotos e assinaturas continuam.

## Regras de uso que protegem os dados

- **Não limpe os dados do Chrome/do app** enquanto houver treinamento "Em andamento" ou "Aguardando envio": isso apaga a cópia do celular antes de ela chegar ao servidor.
- Envie no mesmo dia, assim que houver internet. Se o celular for perdido ou quebrar antes do envio, os dados que estavam só nele se perdem; nenhum app evita isso.
- Depois de confirmados pelo servidor, os treinamentos ficam no celular por 7 dias como cópia de segurança e depois são apagados de lá (continuam no Supabase).
- "Sair" não apaga nada do celular; os pendentes são enviados quando o mesmo instrutor entrar de novo.

## Como funciona o envio

1. Ao finalizar, o treinamento vira "Na fila".
2. O app sobe as fotos e assinaturas para o Storage (pasta do instrutor) e depois chama `registrar_treinamento` no banco, que grava tudo numa transação.
3. Só depois da confirmação do banco ele vira "Enviado".
4. Sem internet: tenta de novo quando a conexão volta, ao reabrir o app e a cada minuto (com intervalo crescente entre falhas).
5. Se o servidor recusar (ex.: dado inválido), aparece **Precisa de correção** com o motivo e o botão **Corrigir**.

## Desenvolvimento local (opcional)

Requer Node.js 20+: `npm install`, `npm run dev`, `npm test`, `npm run test:telas`, `npm run build`.

## Teste da agenda, dos avisos e do painel (versão 6)

- [ ] `<app>/admin/` → entrar com o login de administrador → abas Agenda, Treinamentos, Operadores e Instrutores aparecem.
- [ ] Instrutores: o instrutor de teste aparece com o e-mail.
- [ ] No celular do instrutor: abrir o app → **Ativar avisos** → permitir. No painel, Instrutores mostra "1 celular". **Enviar aviso de teste** → a notificação chega.
- [ ] Agenda → **Novo agendamento** para esse instrutor com "Avisar o instrutor" marcado → a notificação chega → tocar nela abre o app no agendamento.
- [ ] No app: **Iniciar treinamento** → turma preenchida → finalizar e enviar → no painel, o agendamento passa a "Realizado" e o treinamento aparece em Treinamentos com fotos, assinaturas e provas.
- [ ] Cancelar um agendamento no painel → aviso de cancelamento chega e ele some da lista do instrutor.

## Teste da sincronização entre aparelhos (versão 7)

Antes: rodar `supabase/10_rascunhos_nuvem.sql` no SQL Editor. A última consulta do script deve listar a tabela `rascunhos` e 4 regras `treinamentos_arquivos_*`.

> Se aparecer **"must be owner of table objects"** ao criar as regras do Storage, crie-as pelo painel em **Storage → Policies** com as mesmas condições do script e avise para ajustarmos o arquivo.

- [ ] Celular A: novo treinamento → turma + 2 operadores + 3 fotos. No topo aparece **"Na nuvem · HH:MM"**.
- [ ] Computador B: entrar com o **mesmo login** → o treinamento aparece em "Em andamento" com as fotos → continuar até as assinaturas.
- [ ] Voltar ao celular A (ou tocar em Atualizar/reabrir): aparece o que foi feito no computador.
- [ ] **Conflito:** celular A em modo avião, mudar o cliente; no computador, mudar o local. Tirar o modo avião → o app mostra **"Alterado em outro aparelho"** com as duas opções. Escolher uma e conferir no outro aparelho.
- [ ] **Bateria acabou depois de finalizar:** no celular A, finalizar e logo ligar o modo avião (antes de enviar). No computador B, em até 1 minuto o treinamento aparece em "Aguardando envio" e é enviado. Desligar o modo avião em A → ele vai para "Enviados" sem duplicar.
- [ ] **Descartar:** descartar um treinamento em A → em B aparece "Descartado em outro aparelho" com as opções.
- [ ] Depois de enviar: `select id, versao, situacao, aparelho from public.rascunhos;` não mostra o treinamento enviado.
- [ ] Storage: tentar substituir uma foto de treinamento já enviado (pelo app ou API) é recusado.

O que a sincronização **não** faz: o que foi feito num aparelho sem internet só chega à nuvem quando ele se conectar de novo. O indicador no topo mostra até onde está salvo.

## Versão 7.3: sem internet de verdade, "Haverá prova?", cadastro de máquinas e fotos sem localização

O que mudou:

- **Internet só para entrar.** Depois do login, o app funciona inteiro sem internet: abre, cria e finaliza treinamentos, mostra fabricantes e modelos, aplica e imprime a prova. Tudo fica no celular e sobe sozinho quando a conexão volta.
  - O app confere a conexão de verdade com o servidor (sinal fraco ou Wi-Fi sem internet contam como "sem internet") e não espera mais que alguns segundos.
  - Se a sessão não puder ser renovada por falta de internet, o instrutor continua trabalhando com o último login. Só volta para a tela de login quem tocar em **Sair**.
  - Na instalação, o celular guarda **todos** os arquivos do app (antes só guardava o que já tinha sido aberto com internet).
- **Haverá prova?** Depois dos operadores, o instrutor escolhe **Sim** (segue para a prova) ou **Não, só a prática** (vai direto para as fotos e as assinaturas). Sem prova, todos saem aprovados na prática; o instrutor pode marcar **Reprovar** em quem não concluiu. No banco, fica registrado como decisão do instrutor ("Sem prova" no painel).
- **Cadastro de máquinas** no painel (aba **Máquinas**): fabricantes e modelos, com tipo e ativo/inativo. O app baixa a lista ao entrar com internet; no treinamento, ao marcar o fabricante, aparecem os modelos dele para tocar. O que o instrutor digitar fora da lista continua sendo aceito e aparece no painel em "Sem fabricante definido".
- **Fotos sem localização.** O app não pede nem grava mais a localização. Ficam só a hora e se a foto veio da câmera ou da galeria (no app, na lista de presença e no painel). Coordenadas antigas que já estão no banco não aparecem mais no painel.

Instalar nesta ordem:

1. **SQL 12** — SQL Editor → colar `supabase/12_catalogo_maquinas.sql` inteiro → Run. A última consulta mostra quantos fabricantes e máquinas existem. (Sem este passo, o app continua funcionando com a lista antiga, sem os modelos por fabricante.)
2. **Publicar o app** (GitHub Desktop → Commit → Push). Não há mudança no Apps Script.
3. **Painel → Máquinas**: conferir os fabricantes e definir o fabricante dos modelos que aparecem em "Sem fabricante definido".

### Teste da versão 7.3

- [ ] Abrir o app **com internet** uma vez depois da atualização (para o celular guardar a versão nova).
- [ ] Ativar o **modo avião** → fechar e abrir o app → ele abre, mostra "Sem internet" e não pede login.
- [ ] Ainda sem internet: novo treinamento → marcar um fabricante → os modelos dele aparecem → operadores → **Haverá prova? Não** → fotos → assinaturas → Finalizar. Fica "aguardando envio".
- [ ] Outro treinamento sem internet → **Sim** → "Baixar prova para imprimir" funciona.
- [ ] Desligar o modo avião → em até 1 minuto o treinamento é enviado sozinho; o e-mail com os certificados chega normalmente.
- [ ] Painel → abrir esse treinamento: operadores com "Aprovado pelo instrutor · sem prova" e fotos só com a hora.
- [ ] Painel → Máquinas → criar um modelo novo → no celular, abrir o app com internet → o modelo aparece ao marcar o fabricante.

## Versão 7.1: certificado verificável, prova documental e instrutores pelo painel

Instalar nesta ordem (cada passo funciona sozinho; o app continua funcionando se algum faltar):

1. **SQL 11** — SQL Editor → colar `supabase/11_evidencias_verificacao.sql` inteiro → Run. A última consulta mostra `operadores` = `com_codigo` (todos ganharam código) e `true | true`.
2. **Função `gerenciar-instrutor`** — Edge Functions → **Deploy a new function** → **Via Editor** → nome `gerenciar-instrutor` → apagar o exemplo, colar `supabase/functions/gerenciar-instrutor/index.ts` → Deploy. Não precisa de segredo novo.
   - Se, ao criar um instrutor, aparecer "Função sem a chave secreta", adicione em Edge Functions → Secrets: `SB_SECRET_KEY` = a mesma chave secreta (sb_secret_…) que está no Apps Script.
3. **Apps Script** — abrir "Sincronizar Drive - Treinamento PEMT" → selecionar todo o `Código.gs` → colar `apps-script/Codigo.gs` → salvar. Rodar `testarCertificado()` uma vez (autoriza o acesso ao serviço do QR).
4. **Modelo do certificado (Slides)** — abrir "Modelo Certificado - Kimtech":
   - inserir uma **caixa quadrada** (Inserir → Forma → Retângulo) de uns 3 × 3 cm onde o QR deve ficar, escrever dentro exatamente `{{QR_CODE}}`;
   - perto dela, uma caixa de texto: `Verifique a autenticidade: {{CODIGO}}` (fonte pequena).
   - Sem essas caixas, os certificados continuam saindo como antes.
5. **Publicar o app** (GitHub Desktop → Commit → Push).

### Teste da versão 7.1

- [ ] Painel → Instrutores → **Novo instrutor** → aparece a senha provisória → **Copiar mensagem para o instrutor**.
- [ ] No celular, entrar com esse login e a senha provisória → o app pede **Crie a sua senha** → depois entra normal.
- [ ] Painel → **Nova senha** e **Desativar** / **Reativar** num instrutor de teste (desativado não consegue entrar).
- [ ] Treinamento de teste → fotos pela **câmera**: o celular pede a localização → **Permitir**. Cada foto mostra a hora e "local registrado".
- [ ] Enviar → a lista de presença em PDF mostra "registro aberto às … e finalizado às …" e a legenda de cada foto com hora e coordenadas.
- [ ] Painel → abrir o treinamento: fotos com hora/local (link para o mapa) e o **código** de cada operador.
- [ ] Aguardar o e-mail: o certificado tem o **QR**. Apontar a câmera do celular → abre a página **Certificado válido**.
- [ ] Painel → Treinamentos → **Conferir documento** → escolher a lista de presença ou um certificado recebido → "Documento original". Alterar o PDF (ex.: imprimir em PDF de novo) → "Não confere".

**Limites honestos:** a localização depende da permissão e do GPS do celular (foto da galeria não leva localização); a conferência por hash vale para documentos gerados a partir desta versão; o QR é gerado pelo serviço público QuickChart (se ele falhar, o certificado sai com o código escrito e a verificação continua funcionando pela página).
