-- =====================================================================
-- 11 – Prova documental e verificação de certificados
--
-- O que este script faz:
--   * EVIDÊNCIAS do treinamento (gravadas uma única vez, depois do registro):
--       - treinamentos: abertura e finalização do registro no aparelho, impressão digital (SHA-256)
--         da lista de presença em PDF
--       - fotos: hora, latitude/longitude e precisão de cada foto (ou o motivo de não ter localização)
--       - avaliacoes: SHA-256 do comprovante da prova
--       - participantes: SHA-256 do certificado (gravado pelo Apps Script)
--   * VERIFICAÇÃO pública do certificado: cada operador ganha um código (participantes.codigo_verificacao)
--     e a função certificado_verificar responde, para quem tem o código, nome, curso, data e validade,
--     com o CPF mascarado.
--   * cert_payload passa a enviar o código (para o QR do certificado) e o local do treinamento.
--   * admin_conferir_documento: o painel confere se um PDF recebido é idêntico ao original.
--
-- Não altera nem apaga dados existentes. Pode ser executado mais de uma vez.
-- Pré-requisito: scripts anteriores (inclusive o 10). Rodar no SQL Editor, arquivo inteiro.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Colunas novas
-- ---------------------------------------------------------------------
alter table public.treinamentos
  add column if not exists inicio_em    timestamptz,
  add column if not exists fim_em       timestamptz,
  add column if not exists lista_sha256 text check (lista_sha256 is null or lista_sha256 ~ '^[0-9a-f]{64}$');

alter table public.fotos
  add column if not exists tirada_em    timestamptz,
  add column if not exists lat          double precision check (lat is null or lat between -90 and 90),
  add column if not exists lng          double precision check (lng is null or lng between -180 and 180),
  add column if not exists precisao_m   real check (precisao_m is null or precisao_m between 0 and 100000),
  add column if not exists local_status text check (local_status is null or local_status in ('ok', 'negada', 'indisponivel', 'galeria'));

alter table public.avaliacoes
  add column if not exists comprovante_sha256 text check (comprovante_sha256 is null or comprovante_sha256 ~ '^[0-9a-f]{64}$');

-- Código de verificação: 12 caracteres (0-9, A-F), um por operador. Os operadores já registrados
-- também ganham o seu (cada linha recebe um valor diferente).
alter table public.participantes
  add column if not exists codigo_verificacao text not null
    default upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 12)),
  add column if not exists cert_sha256 text check (cert_sha256 is null or cert_sha256 ~ '^[0-9a-f]{64}$');
create unique index if not exists participantes_codigo_verificacao_uq on public.participantes (codigo_verificacao);
create index if not exists treinamentos_lista_sha_idx on public.treinamentos (lista_sha256) where lista_sha256 is not null;
create index if not exists avaliacoes_comprovante_sha_idx on public.avaliacoes (comprovante_sha256) where comprovante_sha256 is not null;
create index if not exists participantes_cert_sha_idx on public.participantes (cert_sha256) where cert_sha256 is not null;

-- Texto -> data/hora, sem erro: valor inválido vira null (o app nunca trava por causa disso)
create or replace function public.ts_seguro(p text)
returns timestamptz
language plpgsql
stable
set search_path = ''
as $$
begin
  return nullif(btrim(coalesce(p, '')), '')::timestamptz;
exception when others then
  return null;
end;
$$;

-- ---------------------------------------------------------------------
-- 2. Evidências enviadas pelo app (depois de registrar_treinamento)
--    p: { id, inicio_em, fim_em, lista_sha256,
--         fotos: [{ path, em, lat, lng, precisao, local }], comprovantes: [{ path, sha256 }] }
--    Grava uma vez: o que já está preenchido não muda (reenvio não altera a prova).
-- ---------------------------------------------------------------------
create or replace function public.registrar_evidencias(p jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := auth.uid();
  v_id   uuid;
  v_dono uuid;
  f      jsonb;
  c      jsonb;
  v_em   timestamptz;
  v_lat  double precision;
  v_lng  double precision;
  v_prec real;
  v_loc  text;
  v_sha  text;
  n_fotos int := 0;
  n_comp  int := 0;
begin
  if v_uid is null then
    raise exception 'Sessão expirada. Entre novamente.' using errcode = '28000';
  end if;
  begin
    v_id := (p ->> 'id')::uuid;
  exception when others then
    raise exception 'Identificador do treinamento inválido.' using errcode = '22023';
  end;
  select instrutor_id into v_dono from public.treinamentos where id = v_id;
  if not found then
    return jsonb_build_object('ok', false, 'motivo', 'treinamento não registrado');
  end if;
  if v_dono <> v_uid then
    raise exception 'Treinamento de outro instrutor.' using errcode = '42501';
  end if;

  -- Treinamento: abertura, finalização e hash da lista
  v_sha := lower(nullif(p ->> 'lista_sha256', ''));
  if v_sha is not null and v_sha !~ '^[0-9a-f]{64}$' then v_sha := null; end if;
  update public.treinamentos t set
    inicio_em = coalesce(t.inicio_em, public.ts_seguro(p ->> 'inicio_em')),
    fim_em    = coalesce(t.fim_em,    public.ts_seguro(p ->> 'fim_em')),
    lista_sha256 = coalesce(t.lista_sha256, v_sha)
  where t.id = v_id;

  -- Fotos
  if jsonb_typeof(p -> 'fotos') = 'array' then
    for f in select jsonb_array_elements(p -> 'fotos') loop
      v_em := public.ts_seguro(f ->> 'em');
      v_loc := f ->> 'local';
      if v_loc is null or v_loc not in ('ok', 'negada', 'indisponivel', 'galeria') then v_loc := 'indisponivel'; end if;
      v_lat := null; v_lng := null; v_prec := null;
      if v_loc = 'ok' and jsonb_typeof(f -> 'lat') = 'number' and jsonb_typeof(f -> 'lng') = 'number' then
        v_lat := (f ->> 'lat')::double precision;
        v_lng := (f ->> 'lng')::double precision;
        if jsonb_typeof(f -> 'precisao') = 'number' then v_prec := least(greatest((f ->> 'precisao')::real, 0), 100000); end if;
        if v_lat not between -90 and 90 or v_lng not between -180 and 180 then
          v_lat := null; v_lng := null; v_prec := null; v_loc := 'indisponivel';
        end if;
      elsif v_loc = 'ok' then
        v_loc := 'indisponivel';
      end if;
      update public.fotos fo
         set tirada_em = v_em, lat = v_lat, lng = v_lng, precisao_m = v_prec, local_status = v_loc
       where fo.treinamento_id = v_id and fo.storage_path = f ->> 'path' and fo.local_status is null;
      if found then n_fotos := n_fotos + 1; end if;
    end loop;
  end if;

  -- Comprovantes das provas
  if jsonb_typeof(p -> 'comprovantes') = 'array' then
    for c in select jsonb_array_elements(p -> 'comprovantes') loop
      v_sha := lower(nullif(c ->> 'sha256', ''));
      continue when v_sha is null or v_sha !~ '^[0-9a-f]{64}$';
      update public.avaliacoes a
         set comprovante_sha256 = v_sha
       where a.treinamento_id = v_id and a.comprovante_path = c ->> 'path' and a.comprovante_sha256 is null;
      if found then n_comp := n_comp + 1; end if;
    end loop;
  end if;

  return jsonb_build_object('ok', true, 'fotos', n_fotos, 'comprovantes', n_comp);
end;
$$;

-- ---------------------------------------------------------------------
-- 3. Verificação pública do certificado (QR code). Sem login.
--    Mostra só o necessário para conferir: nome, CPF mascarado, curso, cliente, data e validade.
-- ---------------------------------------------------------------------
create or replace function public.certificado_verificar(p_codigo text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_cod text := upper(regexp_replace(coalesce(p_codigo, ''), '[^A-Za-z0-9]', '', 'g'));
  r record;
  v_validade date;
begin
  if length(v_cod) <> 12 then
    return jsonb_build_object('encontrado', false);
  end if;
  select pa.nome, pa.cpf, pa.aprovado, t.cliente, t.data_treinamento, t.cidade, t.uf, t.instrutor_nome
    into r
    from public.participantes pa
    join public.treinamentos t on t.id = pa.treinamento_id
   where pa.codigo_verificacao = v_cod;
  if not found then
    return jsonb_build_object('encontrado', false);
  end if;
  v_validade := (r.data_treinamento + interval '2 years')::date;
  return jsonb_build_object(
    'encontrado', true,
    'situacao', case when not r.aprovado then 'nao_aprovado'
                     when v_validade < (now() at time zone 'America/Fortaleza')::date then 'vencido'
                     else 'valido' end,
    'nome', r.nome,
    'cpf', case when r.cpf ~ '^\d{11}$' then '***.' || substr(r.cpf, 4, 3) || '.' || substr(r.cpf, 7, 3) || '-**' else '***' end,
    'curso', 'Treinamento para Operadores de Plataforma Elevatória Móvel de Trabalho (PEMT)',
    'cliente', r.cliente,
    'local', r.cidade || ' - ' || r.uf,
    'data', r.data_treinamento,
    'validade', v_validade,
    'instrutor', r.instrutor_nome,
    'codigo', substr(v_cod, 1, 4) || '-' || substr(v_cod, 5, 4) || '-' || substr(v_cod, 9, 4)
  );
end;
$$;

-- ---------------------------------------------------------------------
-- 4. Certificados (Apps Script): código + local no payload e hash do PDF
-- ---------------------------------------------------------------------
create or replace function public.cert_payload(p_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', t.id,
    'cliente', t.cliente,
    'local', t.local_treinamento,
    'cidade', t.cidade,
    'uf', t.uf,
    'data', t.data_treinamento,
    'instrutor', t.instrutor_nome,
    'email_cliente', t.email_cliente,
    'drive_pasta_url', t.drive_pasta_url,
    'drive_pdf_url', t.drive_pdf_url,
    'cert_pasta_url', t.cert_pasta_url,
    'cert_email_enviado_em', t.cert_email_enviado_em,
    'fabricantes', coalesce((
      select jsonb_agg(f.nome order by f.nome)
      from public.treinamento_fabricantes tf join public.fabricantes f on f.id = tf.fabricante_id
      where tf.treinamento_id = t.id), '[]'::jsonb),
    'maquinas', coalesce((
      select jsonb_agg(m.modelo order by m.modelo)
      from public.treinamento_maquinas tm join public.maquinas m on m.id = tm.maquina_id
      where tm.treinamento_id = t.id), '[]'::jsonb),
    'participantes', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', pa.id, 'ordem', pa.ordem, 'nome', pa.nome, 'cpf', public.formata_cpf(pa.cpf),
        'assinatura_path', pa.assinatura_path, 'cert_url', pa.cert_url,
        'codigo', pa.codigo_verificacao) order by pa.ordem)
      from public.participantes pa where pa.treinamento_id = t.id and pa.aprovado), '[]'::jsonb),
    'reprovados', coalesce((
      select jsonb_agg(pa.nome order by pa.ordem)
      from public.participantes pa where pa.treinamento_id = t.id and not pa.aprovado), '[]'::jsonb)
  )
  from public.treinamentos t
  where t.id = p_id;
$$;

create or replace function public.cert_registrar_hash(p_participante uuid, p_sha text)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.participantes
     set cert_sha256 = lower(p_sha)
   where id = p_participante and lower(coalesce(p_sha, '')) ~ '^[0-9a-f]{64}$';
$$;

-- ---------------------------------------------------------------------
-- 5. Painel: conferir se um PDF é idêntico ao original (pelo SHA-256)
-- ---------------------------------------------------------------------
create or replace function public.admin_conferir_documento(p_sha text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_sha text := lower(btrim(coalesce(p_sha, '')));
begin
  perform public.exigir_admin();
  if v_sha !~ '^[0-9a-f]{64}$' then
    return '[]'::jsonb;
  end if;
  return coalesce((
    select jsonb_agg(x) from (
      select jsonb_build_object('tipo', 'Lista de presença', 'treinamento_id', t.id, 'cliente', t.cliente,
                                'data', t.data_treinamento, 'nome', null) as x
        from public.treinamentos t where t.lista_sha256 = v_sha
      union all
      select jsonb_build_object('tipo', 'Comprovante de prova', 'treinamento_id', t.id, 'cliente', t.cliente,
                                'data', t.data_treinamento, 'nome', pa.nome)
        from public.avaliacoes a
        join public.participantes pa on pa.id = a.participante_id
        join public.treinamentos t on t.id = a.treinamento_id
       where a.comprovante_sha256 = v_sha
      union all
      select jsonb_build_object('tipo', 'Certificado', 'treinamento_id', t.id, 'cliente', t.cliente,
                                'data', t.data_treinamento, 'nome', pa.nome)
        from public.participantes pa
        join public.treinamentos t on t.id = pa.treinamento_id
       where pa.cert_sha256 = v_sha
    ) s
  ), '[]'::jsonb);
end;
$$;

-- ---------------------------------------------------------------------
-- 6. Permissões
-- ---------------------------------------------------------------------
revoke all on function public.ts_seguro(text) from public, anon;
grant execute on function public.ts_seguro(text) to authenticated, service_role;
revoke all on function public.registrar_evidencias(jsonb) from public, anon;
grant execute on function public.registrar_evidencias(jsonb) to authenticated;

revoke all on function public.certificado_verificar(text) from public;
grant execute on function public.certificado_verificar(text) to anon, authenticated;   -- página pública do QR

revoke all on function public.admin_conferir_documento(text) from public, anon;
grant execute on function public.admin_conferir_documento(text) to authenticated;     -- a função confere se é admin

-- Usadas só pelo Apps Script (chave secreta / service_role)
revoke all on function public.cert_payload(uuid) from public, anon, authenticated;
revoke all on function public.cert_registrar_hash(uuid, text) from public, anon, authenticated;
grant execute on function public.cert_payload(uuid) to service_role;
grant execute on function public.cert_registrar_hash(uuid, text) to service_role;

-- Conferência: deve mostrar quantos operadores já têm código (todos) e as funções novas
select (select count(*) from public.participantes) as operadores,
       (select count(*) from public.participantes where codigo_verificacao is not null) as com_codigo,
       to_regprocedure('public.registrar_evidencias(jsonb)') is not null as evidencias_ok,
       to_regprocedure('public.certificado_verificar(text)') is not null as verificacao_ok;
