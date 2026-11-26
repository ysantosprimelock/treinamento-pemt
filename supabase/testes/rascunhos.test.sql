-- Testes do SQL 10 em PostgreSQL real (local). Rodar com: bash supabase/testes/rodar-sql10.sh
-- Qualquer falha interrompe o psql (ON_ERROR_STOP) com a mensagem "FALHA: ...".
\set ON_ERROR_STOP on
\set QUIET on

create function public.t_ok(c boolean, m text) returns void language plpgsql as $$
begin
  if c is distinct from true then raise exception 'FALHA: %', m; end if;
  raise notice 'ok   %', m;
end $$;
grant execute on function public.t_ok(boolean, text) to authenticated, anon;

-- Usuários: U1 e U2 instrutores, AD admin
insert into auth.users (id, email) values
  ('11111111-1111-1111-1111-111111111111', 'u1@teste'),
  ('22222222-2222-2222-2222-222222222222', 'u2@teste'),
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'adm@teste');
insert into public.perfis (id, nome, papel) values
  ('11111111-1111-1111-1111-111111111111', 'INSTRUTOR UM', 'instrutor'),
  ('22222222-2222-2222-2222-222222222222', 'INSTRUTOR DOIS', 'instrutor'),
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'ADMIN', 'admin');
insert into public.provas (id, titulo, nota_minima, questoes) values
  ('P1', 'Prova teste', 0.5, '[{"p":"1","a":["A","B"],"c":0},{"p":"2","a":["A","B"],"c":1}]');
grant select, insert, update, delete on public.treinamentos to postgres;

-- ===================== Rascunhos =====================
set role authenticated;
select set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', false);

select public.t_ok((public.rascunho_salvar('{"id":"00000000-0000-0000-0000-0000000000a1","dados":{"cliente":"ACME"},"versao_base":0,"aparelho":"Android · Chrome"}') ->> 'versao')::int = 1,
  'novo rascunho entra na versão 1');
select public.t_ok((public.rascunho_salvar('{"id":"00000000-0000-0000-0000-0000000000a1","dados":{"cliente":"ACME 2"},"versao_base":1}') ->> 'versao')::int = 2,
  'gravação com a versão certa sobe para a versão 2');
select public.t_ok((public.rascunho_salvar('{"id":"00000000-0000-0000-0000-0000000000a1","dados":{"cliente":"OUTRO APARELHO"},"versao_base":1,"aparelho":"Windows · Edge"}') ->> 'conflito')::boolean,
  'gravação com versão antiga devolve conflito');
select public.t_ok((select dados ->> 'cliente' from public.rascunhos where id = '00000000-0000-0000-0000-0000000000a1') = 'ACME 2',
  'conflito não sobrescreve os dados da nuvem');
select public.t_ok((public.rascunho_salvar('{"id":"00000000-0000-0000-0000-0000000000a9","dados":{},"versao_base":3}') ->> 'removido')::boolean,
  'versão > 0 de rascunho que não existe = descartado em outro aparelho');
select public.t_ok((select count(*) from public.rascunhos) = 1, 'instrutor vê o próprio rascunho');

do $$ begin
  insert into public.rascunhos (id, dados) values (gen_random_uuid(), '{}');
  raise exception 'FALHA: insert direto deveria ser negado';
exception when insufficient_privilege then raise notice 'ok   insert direto na tabela é negado';
end $$;

do $$ begin
  perform public.rascunho_salvar(jsonb_build_object('id', gen_random_uuid(), 'versao_base', 0,
    'dados', jsonb_build_object('x', repeat('a', 530000))));
  raise exception 'FALHA: rascunho grande demais deveria ser recusado';
exception when invalid_parameter_value then raise notice 'ok   rascunho acima de 512 KB é recusado';
end $$;

-- Outro instrutor
select set_config('request.jwt.claim.sub', '22222222-2222-2222-2222-222222222222', false);
select public.t_ok((select count(*) from public.rascunhos) = 0, 'outro instrutor não vê o rascunho');
do $$ begin
  perform public.rascunho_salvar('{"id":"00000000-0000-0000-0000-0000000000a1","dados":{"cliente":"INVASOR"},"versao_base":2}');
  raise exception 'FALHA: outro instrutor não pode gravar';
exception when insufficient_privilege then raise notice 'ok   outro instrutor não consegue gravar por cima';
end $$;
select public.t_ok((public.rascunho_excluir('00000000-0000-0000-0000-0000000000a1') ->> 'removido')::boolean = false,
  'outro instrutor não consegue excluir');

-- Admin vê
select set_config('request.jwt.claim.sub', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', false);
select public.t_ok((select count(*) from public.rascunhos) = 1, 'admin vê os rascunhos');
reset role;

set role anon;
do $$ begin
  perform 1 from public.rascunhos;
  raise exception 'FALHA: anon não deveria ler';
exception when insufficient_privilege then raise notice 'ok   sem login não lê rascunhos';
end $$;
do $$ begin
  perform public.rascunho_salvar('{}');
  raise exception 'FALHA: anon não deveria executar';
exception when insufficient_privilege then raise notice 'ok   sem login não executa rascunho_salvar';
end $$;
reset role;

-- ===================== Storage + registro =====================
set role authenticated;
select set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', false);
insert into storage.objects (bucket_id, name) values
  ('treinamentos', '11111111-1111-1111-1111-111111111111/00000000-0000-0000-0000-0000000000a1/fotos/x1.jpg'),
  ('treinamentos', '11111111-1111-1111-1111-111111111111/00000000-0000-0000-0000-0000000000a1/fotos/x2.jpg'),
  ('treinamentos', '11111111-1111-1111-1111-111111111111/00000000-0000-0000-0000-0000000000a1/fotos/x3.jpg'),
  ('treinamentos', '11111111-1111-1111-1111-111111111111/00000000-0000-0000-0000-0000000000a1/fotos/apagar.jpg'),
  ('treinamentos', '11111111-1111-1111-1111-111111111111/00000000-0000-0000-0000-0000000000a1/assinaturas/k1-r1.png');
select public.t_ok(true, 'instrutor envia arquivos do rascunho para a pasta definitiva');
delete from storage.objects where name like '%/fotos/apagar.jpg';
select public.t_ok((select count(*) from storage.objects where name like '%apagar.jpg') = 0, 'instrutor apaga arquivo do rascunho (foto removida)');
do $$ begin
  insert into storage.objects (bucket_id, name) values ('treinamentos', '22222222-2222-2222-2222-222222222222/x/fotos/a.jpg');
  raise exception 'FALHA: pasta de outro instrutor';
exception when insufficient_privilege then raise notice 'ok   não envia para a pasta de outro instrutor';
end $$;

select public.t_ok((public.registrar_treinamento('{
  "id":"00000000-0000-0000-0000-0000000000a1","cliente":"ACME","local":"PATIO","cidade":"FORTALEZA","uf":"CE","data":"2026-11-26",
  "fabricantes":["Genie"],"maquinas":["GS-1930"],
  "fotos":["11111111-1111-1111-1111-111111111111/00000000-0000-0000-0000-0000000000a1/fotos/x1.jpg",
           "11111111-1111-1111-1111-111111111111/00000000-0000-0000-0000-0000000000a1/fotos/x2.jpg",
           "11111111-1111-1111-1111-111111111111/00000000-0000-0000-0000-0000000000a1/fotos/x3.jpg"],
  "participantes":[{"nome":"JOSE DA SILVA","cpf":"529.982.247-25","assinatura_path":"11111111-1111-1111-1111-111111111111/00000000-0000-0000-0000-0000000000a1/assinaturas/k1-r1.png"}]
}') ->> 'ok')::boolean, 'registrar_treinamento aceita arquivos com nome do rascunho (não 01.jpg)');
select public.t_ok((select count(*) from public.rascunhos) = 0, 'gatilho apaga o rascunho quando o treinamento é registrado');
select public.t_ok((public.rascunho_salvar('{"id":"00000000-0000-0000-0000-0000000000a1","dados":{},"versao_base":2}') ->> 'ja_enviado')::boolean,
  'gravar rascunho de treinamento já registrado devolve ja_enviado');
select public.t_ok((select count(*) from public.rascunhos) = 0, 'e não recria o rascunho');

do $$ begin
  update storage.objects set owner = owner where name like '%/fotos/x1.jpg';
  if found then raise exception 'FALHA: update depois do registro deveria afetar 0 linhas'; end if;
  raise notice 'ok   não troca arquivo de treinamento já registrado (update)';
end $$;
do $$ begin
  delete from storage.objects where name like '%/fotos/x1.jpg';
  if found then raise exception 'FALHA: delete depois do registro deveria afetar 0 linhas'; end if;
  raise notice 'ok   não apaga arquivo de treinamento já registrado';
end $$;
do $$ begin
  insert into storage.objects (bucket_id, name) values ('treinamentos', '11111111-1111-1111-1111-111111111111/00000000-0000-0000-0000-0000000000a1/fotos/nova.jpg');
  raise exception 'FALHA: insert depois do registro';
exception when insufficient_privilege then raise notice 'ok   não adiciona arquivo a treinamento já registrado';
end $$;

-- ===================== prova_assinar =====================
select public.t_ok((public.prova_abrir_sessao('{"treinamento_id":"00000000-0000-0000-0000-0000000000b1","prova_id":"P1","cliente":"ACME","data":"2026-11-26","operadores":[{"cpf":"529.982.247-25","nome":"JOSE DA SILVA"}]}') ->> 'token') is not null,
  'instrutor abre a sessão da prova');
reset role;
select token as tk from public.prova_sessoes where treinamento_id = '00000000-0000-0000-0000-0000000000b1' \gset
set role anon;
select public.t_ok((public.prova_responder(:'tk', '52998224725', '[0,1]') ->> 'aprovado')::boolean, 'operador responde a prova pelo link');
select public.t_ok((public.prova_assinar(:'tk', '52998224725', 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==') ->> 'ok')::boolean,
  'operador assina no celular');
select public.t_ok((public.prova_assinar(:'tk', '52998224725', 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEklEQVR42mNk+M9QzwAEjDAGACCDAv8cI7IoAAAAAElFTkSuQmCC') ->> 'ja_existia')::boolean,
  'segunda assinatura com o mesmo CPF não substitui (ja_existia)');
reset role;
select public.t_ok((select octet_length(png) from public.prova_assinaturas where token = :'tk') < 75, 'a assinatura gravada continua sendo a primeira');

-- ===================== agenda_vincular =====================
insert into public.agendamentos (id, cliente, data_treinamento, instrutor_id) values
  ('00000000-0000-0000-0000-0000000000c2', 'OUTRO', '2026-12-01', '22222222-2222-2222-2222-222222222222');
set role authenticated;
select set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', false);
select public.t_ok(public.agenda_vincular('{"treinamento_id":"00000000-0000-0000-0000-0000000000a1","agendamento_id":"00000000-0000-0000-0000-0000000000c2"}') ->> 'motivo' = 'agendamento de outro instrutor',
  'instrutor não liga treinamento ao agendamento de outro');
reset role;
select public.t_ok((select status from public.agendamentos where id = '00000000-0000-0000-0000-0000000000c2') = 'agendado', 'agendamento do outro continua "agendado"');
set role authenticated;
select set_config('request.jwt.claim.sub', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', false);
select public.t_ok((public.agenda_vincular('{"treinamento_id":"00000000-0000-0000-0000-0000000000a1","agendamento_id":"00000000-0000-0000-0000-0000000000c2"}') ->> 'ok')::boolean,
  'admin continua podendo ligar qualquer um');
reset role;

-- Permissões: as funções novas não abrem nada para anon
select public.t_ok(not has_function_privilege('anon', 'public.rascunho_salvar(jsonb)', 'EXECUTE')
  and not has_function_privilege('anon', 'public.rascunho_excluir(uuid)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'public.rascunhos_apos_registro()', 'EXECUTE'),
  'funções novas fechadas para quem não está logado');
select public.t_ok(has_function_privilege('anon', 'public.prova_assinar(text,text,text)', 'EXECUTE'),
  'prova_assinar continua aberta para o link do QR (permissão mantida)');

\warn 'TODOS OS TESTES DO SQL 10 PASSARAM'
