-- Testes do SQL 11 em PostgreSQL real (local). Rodar com: bash supabase/testes/rodar-sql.sh
-- Usa o estado deixado por rascunhos.test.sql (treinamento ...a1 registrado pelo U1, com 3 fotos e 1 operador).
\set ON_ERROR_STOP on
\set QUIET on

-- Os operadores que já existiam ganharam código
select public.t_ok((select count(*) from public.participantes where codigo_verificacao ~ '^[0-9A-F]{12}$') = (select count(*) from public.participantes),
  'operadores já registrados ganharam código de verificação');
insert into public.participantes (treinamento_id, ordem, nome, cpf, assinatura_path)
select '00000000-0000-0000-0000-0000000000a1', 9, 'OUTRO OPERADOR TESTE', '12345678909', 'x' ;
select public.t_ok((select count(distinct codigo_verificacao) from public.participantes) = (select count(*) from public.participantes),
  'cada operador tem um código diferente');
delete from public.participantes where ordem = 9;
select codigo_verificacao as cod from public.participantes where treinamento_id = '00000000-0000-0000-0000-0000000000a1' limit 1 \gset

-- ===================== registrar_evidencias =====================
set role authenticated;
select set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', false);
select public.t_ok((public.registrar_evidencias(jsonb_build_object(
  'id', '00000000-0000-0000-0000-0000000000a1',
  'inicio_em', '2026-11-26T11:02:00.000Z', 'fim_em', '2026-11-26T14:40:00.000Z',
  'lista_sha256', repeat('ab', 32),
  'fotos', jsonb_build_array(
    jsonb_build_object('path', '11111111-1111-1111-1111-111111111111/00000000-0000-0000-0000-0000000000a1/fotos/x1.jpg',
                       'em', '2026-11-26T12:10:00Z', 'lat', -3.7319, 'lng', -38.5267, 'precisao', 12, 'local', 'ok'),
    jsonb_build_object('path', '11111111-1111-1111-1111-111111111111/00000000-0000-0000-0000-0000000000a1/fotos/x2.jpg',
                       'em', 'data-quebrada', 'local', 'negada'),
    jsonb_build_object('path', '11111111-1111-1111-1111-111111111111/00000000-0000-0000-0000-0000000000a1/fotos/x3.jpg',
                       'em', '2026-11-26T12:20:00Z', 'lat', 999, 'lng', 0, 'local', 'ok'))
)) ->> 'fotos')::int = 3, 'instrutor grava as evidências das 3 fotos');
reset role;
select public.t_ok((select inicio_em = '2026-11-26T11:02:00Z' and fim_em = '2026-11-26T14:40:00Z' and lista_sha256 = repeat('ab', 32)
                      from public.treinamentos where id = '00000000-0000-0000-0000-0000000000a1'), 'abertura, finalização e hash da lista gravados');
select public.t_ok((select lat = -3.7319 and lng = -38.5267 and precisao_m = 12 and local_status = 'ok' and tirada_em is not null
                      from public.fotos where storage_path like '%x1.jpg'), 'foto 1: hora e localização');
select public.t_ok((select tirada_em is null and lat is null and local_status = 'negada' from public.fotos where storage_path like '%x2.jpg'),
  'foto 2: data inválida vira vazio (sem erro) e "negada" fica registrado');
select public.t_ok((select lat is null and local_status = 'indisponivel' from public.fotos where storage_path like '%x3.jpg'),
  'foto 3: coordenada impossível é descartada');

set role authenticated;
select set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', false);
select public.t_ok((public.registrar_evidencias(jsonb_build_object(
  'id', '00000000-0000-0000-0000-0000000000a1', 'inicio_em', '2030-01-01T00:00:00Z', 'lista_sha256', repeat('cd', 32),
  'fotos', jsonb_build_array(jsonb_build_object('path', '11111111-1111-1111-1111-111111111111/00000000-0000-0000-0000-0000000000a1/fotos/x1.jpg',
                                                 'lat', 10, 'lng', 10, 'local', 'ok'))
)) ->> 'fotos')::int = 0, 'reenvio não altera foto já registrada');
reset role;
select public.t_ok((select inicio_em = '2026-11-26T11:02:00Z' and lista_sha256 = repeat('ab', 32) from public.treinamentos
                     where id = '00000000-0000-0000-0000-0000000000a1'), 'evidências gravadas uma vez: não podem ser trocadas depois');

set role authenticated;
select set_config('request.jwt.claim.sub', '22222222-2222-2222-2222-222222222222', false);
do $$ begin
  perform public.registrar_evidencias('{"id":"00000000-0000-0000-0000-0000000000a1","inicio_em":"2026-01-01T00:00:00Z"}');
  raise exception 'FALHA: outro instrutor não pode gravar evidências';
exception when insufficient_privilege then raise notice 'ok   outro instrutor não grava evidências no treinamento alheio';
end $$;
select public.t_ok((public.registrar_evidencias('{"id":"00000000-0000-0000-0000-0000000000f9"}') ->> 'ok')::boolean = false,
  'treinamento não registrado: responde ok=false (o app tenta de novo depois)');
reset role;

-- ===================== certificado_verificar (sem login) =====================
set role anon;
select public.t_ok((public.certificado_verificar(:'cod') ->> 'encontrado')::boolean, 'código válido é encontrado sem login');
select public.t_ok(public.certificado_verificar(lower(substr(:'cod',1,4) || '-' || substr(:'cod',5,4) || ' ' || substr(:'cod',9))) ->> 'nome' = 'JOSE DA SILVA',
  'aceita minúsculas, traço e espaço no código');
select public.t_ok(public.certificado_verificar(:'cod') ->> 'cpf' = '***.982.247-**', 'CPF aparece mascarado');
select public.t_ok(public.certificado_verificar(:'cod') ->> 'validade' = '2028-11-26', 'validade = data + 2 anos');
select public.t_ok(public.certificado_verificar(:'cod') ->> 'situacao' = 'valido', 'situação: válido');
select public.t_ok(not (public.certificado_verificar(:'cod') ? 'treinamento_id') and not (public.certificado_verificar(:'cod') ? 'assinatura_path'),
  'não expõe ids internos nem caminhos de arquivos');
select public.t_ok((public.certificado_verificar('ABCDEF123456') ->> 'encontrado')::boolean = false, 'código inexistente: não encontrado');
select public.t_ok((public.certificado_verificar('x'' or 1=1 --') ->> 'encontrado')::boolean = false, 'texto malicioso não quebra nada');
do $$ begin
  perform public.registrar_evidencias('{}');
  raise exception 'FALHA: anon não pode gravar evidências';
exception when insufficient_privilege then raise notice 'ok   sem login não grava evidências';
end $$;
do $$ begin
  perform public.cert_registrar_hash(gen_random_uuid(), repeat('a', 64));
  raise exception 'FALHA: anon não pode gravar hash de certificado';
exception when insufficient_privilege then raise notice 'ok   sem login não grava hash de certificado';
end $$;
do $$ begin
  perform public.cert_payload(gen_random_uuid());
  raise exception 'FALHA: anon não pode ler cert_payload';
exception when insufficient_privilege then raise notice 'ok   sem login não lê os dados completos do certificado';
end $$;
reset role;

update public.treinamentos set data_treinamento = '2023-01-10' where id = '00000000-0000-0000-0000-0000000000a1';
set role anon;
select public.t_ok(public.certificado_verificar(:'cod') ->> 'situacao' = 'vencido', 'mais de 2 anos: vencido');
reset role;
update public.participantes set aprovado = false where treinamento_id = '00000000-0000-0000-0000-0000000000a1';
set role anon;
select public.t_ok(public.certificado_verificar(:'cod') ->> 'situacao' = 'nao_aprovado', 'reprovado: não aprovado');
reset role;
update public.treinamentos set data_treinamento = '2026-11-26' where id = '00000000-0000-0000-0000-0000000000a1';
update public.participantes set aprovado = true where treinamento_id = '00000000-0000-0000-0000-0000000000a1';

-- ===================== certificados (Apps Script = service_role) =====================
select id as part_id from public.participantes where codigo_verificacao = :'cod' \gset
set role service_role;
select public.t_ok((public.cert_payload('00000000-0000-0000-0000-0000000000a1') -> 'participantes' -> 0 ->> 'codigo') = :'cod',
  'cert_payload envia o código de cada operador');
select public.t_ok(public.cert_payload('00000000-0000-0000-0000-0000000000a1') ->> 'local' = 'PATIO', 'cert_payload envia o local do treinamento');
select public.cert_registrar_hash(:'part_id', repeat('EF', 32));
reset role;
select public.t_ok((select cert_sha256 from public.participantes where codigo_verificacao = :'cod') = repeat('ef', 32), 'hash do certificado gravado');

-- ===================== conferir documento (admin) =====================
set role authenticated;
select set_config('request.jwt.claim.sub', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', false);
select public.t_ok(public.admin_conferir_documento(repeat('ab', 32)) -> 0 ->> 'tipo' = 'Lista de presença', 'admin confere a lista de presença pelo hash');
select public.t_ok(public.admin_conferir_documento(repeat('ef', 32)) -> 0 ->> 'nome' = 'JOSE DA SILVA', 'admin confere o certificado pelo hash');
select public.t_ok(jsonb_array_length(public.admin_conferir_documento(repeat('00', 32))) = 0, 'PDF alterado: não confere com nada');
select set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', false);
do $$ begin
  perform public.admin_conferir_documento(repeat('ab', 32));
  raise exception 'FALHA: instrutor não pode usar a conferência do painel';
exception when insufficient_privilege then raise notice 'ok   conferência de documentos só para admin';
end $$;
reset role;

\warn 'TODOS OS TESTES DO SQL 11 PASSARAM'
