-- Funções do banco de produção (App - Treinamento), exportadas em 26/11/2026 com pg_get_functiondef.
-- Só para os testes locais. NÃO rode no Supabase: o banco real já tem estas funções.
-- (As do 09 e is_admin ficam de fora: vêm do 09 e do base-esquema.sql.)

set check_function_bodies = off;  -- as funções se referenciam; a ordem alfabética não importa assim

CREATE OR REPLACE FUNCTION public.cert_concluir(p_id uuid)
 RETURNS void
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
  update public.treinamentos
     set cert_status = 'ok', cert_erro = null, cert_lock_ate = null, cert_processado_em = now()
   where id = p_id;
$function$;

CREATE OR REPLACE FUNCTION public.cert_definir_pasta(p_id uuid, p_url text)
 RETURNS void
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
  update public.treinamentos set cert_pasta_url = p_url where id = p_id;
$function$;

CREATE OR REPLACE FUNCTION public.cert_falhar(p_id uuid, p_erro text)
 RETURNS void
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
  update public.treinamentos
     set cert_status = 'erro',
         cert_erro = left(coalesce(p_erro, 'erro desconhecido'), 1000),
         cert_lock_ate = null,
         cert_proxima_tentativa = now() + (cert_tentativas * interval '10 minutes')
   where id = p_id;
$function$;

CREATE OR REPLACE FUNCTION public.cert_marcar_email(p_id uuid)
 RETURNS void
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
  update public.treinamentos set cert_email_enviado_em = now() where id = p_id;
$function$;

CREATE OR REPLACE FUNCTION public.cert_pausar(p_id uuid)
 RETURNS void
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
  update public.treinamentos
     set cert_status = 'pendente', cert_tentativas = greatest(cert_tentativas - 1, 0), cert_lock_ate = null
   where id = p_id and cert_status = 'processando';
$function$;

CREATE OR REPLACE FUNCTION public.cert_payload(p_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select jsonb_build_object(
    'id', t.id,
    'cliente', t.cliente,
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
        'assinatura_path', pa.assinatura_path, 'cert_url', pa.cert_url) order by pa.ordem)
      from public.participantes pa where pa.treinamento_id = t.id and pa.aprovado), '[]'::jsonb),
    'reprovados', coalesce((
      select jsonb_agg(pa.nome order by pa.ordem)
      from public.participantes pa where pa.treinamento_id = t.id and not pa.aprovado), '[]'::jsonb)
  )
  from public.treinamentos t
  where t.id = p_id;
$function$;

CREATE OR REPLACE FUNCTION public.cert_registrar_participante(p_participante uuid, p_url text)
 RETURNS void
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
  update public.participantes set cert_url = p_url where id = p_participante;
$function$;

CREATE OR REPLACE FUNCTION public.cert_reservar_proximo()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  t public.treinamentos;
begin
  select * into t
  from public.treinamentos
  where drive_status = 'ok'
    and (   (cert_status = 'pendente' and cert_proxima_tentativa <= now())
         or (cert_status = 'erro' and cert_tentativas < 5 and cert_proxima_tentativa <= now())
         or (cert_status = 'processando' and cert_tentativas < 10 and cert_lock_ate < now()))
  order by enviado_em
  limit 1
  for update skip locked;

  if not found then
    return null;
  end if;

  update public.treinamentos
     set cert_status = 'processando',
         cert_tentativas = cert_tentativas + 1,
         cert_lock_ate = now() + interval '15 minutes'
   where id = t.id;

  return public.cert_payload(t.id);
end;
$function$;

CREATE OR REPLACE FUNCTION public.cpf_valido(cpf text)
 RETURNS boolean
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO ''
AS $function$
declare
  d int[];
  s int;
  i int;
  t int;
  dv int;
begin
  if cpf is null or cpf !~ '^\d{11}$' or cpf ~ '^(\d)\1{10}$' then
    return false;
  end if;
  for i in 1..11 loop
    d[i] := substr(cpf, i, 1)::int;
  end loop;
  for t in 9..10 loop
    s := 0;
    for i in 1..t loop
      s := s + d[i] * (t + 2 - i);
    end loop;
    dv := ((s * 10) % 11) % 10;
    if dv <> d[t + 1] then
      return false;
    end if;
  end loop;
  return true;
end;
$function$;

CREATE OR REPLACE FUNCTION public.drive_concluir(p_id uuid, p_pasta_url text, p_pdf_url text)
 RETURNS void
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
  update public.treinamentos
     set drive_status = 'ok',
         drive_pasta_url = p_pasta_url,
         drive_pdf_url = p_pdf_url,
         drive_erro = null,
         drive_lock_ate = null,
         drive_processado_em = now()
   where id = p_id;
$function$;

CREATE OR REPLACE FUNCTION public.drive_falhar(p_id uuid, p_erro text)
 RETURNS void
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
  update public.treinamentos
     set drive_status = 'erro',
         drive_erro = left(coalesce(p_erro, 'erro desconhecido'), 1000),
         drive_lock_ate = null,
         drive_proxima_tentativa = now() + (drive_tentativas * interval '5 minutes')
   where id = p_id;
$function$;

CREATE OR REPLACE FUNCTION public.drive_payload(p_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select jsonb_build_object(
    'id', t.id,
    'cliente', t.cliente,
    'local', t.local_treinamento,
    'cidade', t.cidade,
    'uf', t.uf,
    'data', t.data_treinamento,
    'instrutor', t.instrutor_nome,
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
        'ordem', pa.ordem, 'nome', pa.nome, 'cpf', public.formata_cpf(pa.cpf),
        'funcao', pa.funcao, 'assinatura_path', pa.assinatura_path, 'aprovado', pa.aprovado) order by pa.ordem)
      from public.participantes pa where pa.treinamento_id = t.id), '[]'::jsonb),
    'fotos', coalesce((
      select jsonb_agg(jsonb_build_object('ordem', fo.ordem, 'path', fo.storage_path) order by fo.ordem)
      from public.fotos fo where fo.treinamento_id = t.id), '[]'::jsonb),
    'provas', coalesce((
      select jsonb_agg(jsonb_build_object('ordem', pa.ordem, 'nome', pa.nome, 'path', av.comprovante_path) order by pa.ordem)
      from public.avaliacoes av join public.participantes pa on pa.id = av.participante_id
      where av.treinamento_id = t.id and av.comprovante_path is not null), '[]'::jsonb)
  )
  from public.treinamentos t
  where t.id = p_id;
$function$;

CREATE OR REPLACE FUNCTION public.drive_reservar_proximo()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  t public.treinamentos;
begin
  select * into t
  from public.treinamentos
  where (drive_status = 'pendente')
     or (drive_status = 'erro' and drive_tentativas < 5 and drive_proxima_tentativa <= now())
     or (drive_status = 'processando' and drive_tentativas < 5 and drive_lock_ate < now())
  order by enviado_em
  limit 1
  for update skip locked;

  if not found then
    return null;
  end if;

  update public.treinamentos
     set drive_status = 'processando',
         drive_tentativas = drive_tentativas + 1,
         drive_lock_ate = now() + interval '10 minutes'
   where id = t.id;

  return public.drive_payload(t.id);
end;
$function$;

CREATE OR REPLACE FUNCTION public.formata_cpf(cpf text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  select case when cpf ~ '^\d{11}$'
    then substr(cpf, 1, 3) || '.' || substr(cpf, 4, 3) || '.' || substr(cpf, 7, 3) || '-' || substr(cpf, 10, 2)
    else cpf end;
$function$;

CREATE OR REPLACE FUNCTION public.handle_new_user()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  insert into public.perfis (id, nome)
  values (
    new.id,
    coalesce(nullif(btrim(new.raw_user_meta_data ->> 'nome'), ''), split_part(coalesce(new.email, 'instrutor'), '@', 1))
  )
  on conflict (id) do nothing;
  return new;
end;
$function$;

CREATE OR REPLACE FUNCTION public.prova_abrir_sessao(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_uid   uuid := auth.uid();
  v_id    uuid;
  v_prova text;
  v_ops   jsonb := '[]'::jsonb;
  v_cpfs  text[] := '{}';
  v_item  jsonb;
  v_cpf   text;
  v_nome  text;
  v_n     int := 0;
  s       public.prova_sessoes;
begin
  if v_uid is null then
    raise exception 'Sessão expirada. Entre novamente.' using errcode = '28000';
  end if;
  if not exists (select 1 from public.perfis where id = v_uid and ativo) then
    raise exception 'Usuário sem permissão.' using errcode = '42501';
  end if;
  v_id := (p ->> 'treinamento_id')::uuid;
  if v_id is null then raise exception 'Identificador do treinamento ausente.'; end if;
  if exists (select 1 from public.treinamentos where id = v_id) then
    raise exception 'Este treinamento já foi enviado; a prova não pode mais ser aberta.';
  end if;
  v_prova := coalesce(nullif(btrim(p ->> 'prova_id'), ''),
                      (select id from public.provas order by criada_em desc, id desc limit 1));
  if not exists (select 1 from public.provas where id = v_prova) then
    raise exception 'Prova % não encontrada.', v_prova;
  end if;

  if jsonb_typeof(p -> 'operadores') is distinct from 'array' or jsonb_array_length(p -> 'operadores') = 0 then
    raise exception 'Cadastre os operadores antes de abrir a prova.';
  end if;
  if jsonb_array_length(p -> 'operadores') > 200 then
    raise exception 'Máximo de 200 operadores por treinamento.';
  end if;
  for v_item in select jsonb_array_elements(p -> 'operadores') loop
    v_n := v_n + 1;
    v_cpf := regexp_replace(coalesce(v_item ->> 'cpf', ''), '\D', '', 'g');
    if not public.cpf_valido(v_cpf) then raise exception 'Operador %: CPF inválido.', v_n; end if;
    if v_cpf = any (v_cpfs) then raise exception 'Operador %: CPF repetido.', v_n; end if;
    v_cpfs := v_cpfs || v_cpf;
    v_nome := upper(regexp_replace(btrim(coalesce(v_item ->> 'nome', '')), '\s+', ' ', 'g'));
    v_ops := v_ops || jsonb_build_array(jsonb_build_object('cpf', v_cpf, 'nome', v_nome));
  end loop;

  select * into s from public.prova_sessoes where treinamento_id = v_id for update;
  if found then
    if s.instrutor_id <> v_uid then
      raise exception 'Treinamento pertence a outro instrutor.' using errcode = '42501';
    end if;
    update public.prova_sessoes
       set operadores = v_ops,
           prova_id = v_prova,
           cliente = nullif(btrim(p ->> 'cliente'), ''),
           data_treinamento = nullif(p ->> 'data', '')::date,
           atualizada_em = now(),
           expira_em = greatest(expira_em, now() + interval '12 hours')
     where token = s.token
     returning * into s;
  else
    insert into public.prova_sessoes (token, treinamento_id, instrutor_id, prova_id, cliente, data_treinamento, operadores, expira_em)
    values (replace(gen_random_uuid()::text, '-', ''), v_id, v_uid, v_prova,
            nullif(btrim(p ->> 'cliente'), ''), nullif(p ->> 'data', '')::date, v_ops, now() + interval '12 hours')
    returning * into s;
  end if;

  return jsonb_build_object('token', s.token, 'expira_em', s.expira_em, 'prova_id', s.prova_id, 'operadores', jsonb_array_length(s.operadores));
end;
$function$;

CREATE OR REPLACE FUNCTION public.prova_assinar(p_token text, p_cpf text, p_png text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  s     public.prova_sessoes;
  v_cpf text := regexp_replace(coalesce(p_cpf, ''), '\D', '', 'g');
  v_png bytea;
  v_em  timestamptz := now();
begin
  s := public.prova_sessao_valida(p_token);
  if not exists (select 1 from jsonb_array_elements(s.operadores) as o where o ->> 'cpf' = v_cpf) then
    raise exception 'CPF não encontrado nesta turma. Confira os números ou fale com o instrutor.' using errcode = 'P0002';
  end if;
  if not exists (select 1 from public.prova_tentativas where token = s.token and cpf = v_cpf) then
    raise exception 'Envie a prova antes de assinar.';
  end if;
  if p_png is null or length(p_png) > 400000 then
    raise exception 'Assinatura inválida. Tente de novo.';
  end if;
  begin
    v_png := decode(regexp_replace(p_png, '^data:image/png;base64,', ''), 'base64');
  exception when others then
    raise exception 'Assinatura inválida. Tente de novo.';
  end;
  if octet_length(v_png) < 67 or octet_length(v_png) > 300000
     or substring(v_png from 1 for 8) <> '\x89504e470d0a1a0a'::bytea then
    raise exception 'Assinatura inválida. Tente de novo.';
  end if;
  insert into public.prova_assinaturas (token, cpf, png, criada_em)
  values (s.token, v_cpf, v_png, v_em)
  on conflict (token, cpf) do update set png = excluded.png, criada_em = excluded.criada_em;
  return jsonb_build_object('ok', true, 'em', v_em);
end;
$function$;

CREATE OR REPLACE FUNCTION public.prova_assinatura(p_treinamento uuid, p_cpf text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select jsonb_build_object('cpf', a.cpf, 'em', a.criada_em, 'png', translate(encode(a.png, 'base64'), E'\n', ''))
  from public.prova_assinaturas a
  join public.prova_sessoes s on s.token = a.token
  where s.treinamento_id = p_treinamento
    and s.instrutor_id = auth.uid()
    and exists (select 1 from public.perfis pe where pe.id = auth.uid() and pe.ativo)
    and a.cpf = regexp_replace(coalesce(p_cpf, ''), '\D', '', 'g');
$function$;

CREATE OR REPLACE FUNCTION public.prova_corrigir(p_prova text, p_respostas jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_prova  public.provas;
  v_total  int;
  v_acertos int := 0;
  v_r      jsonb;
  v_n      int;
  v_min    int;
  i        int;
begin
  select * into v_prova from public.provas where id = p_prova;
  if not found then
    raise exception 'Prova % não encontrada.', coalesce(p_prova, '(vazia)');
  end if;
  v_total := jsonb_array_length(v_prova.questoes);
  if p_respostas is null or jsonb_typeof(p_respostas) <> 'array' or jsonb_array_length(p_respostas) <> v_total then
    raise exception 'Responda todas as % questões.', v_total;
  end if;
  for i in 0 .. v_total - 1 loop
    v_r := p_respostas -> i;
    v_n := jsonb_array_length(v_prova.questoes -> i -> 'a');
    if jsonb_typeof(v_r) <> 'number' or v_r::text !~ '^\d+$' or v_r::text::int >= v_n then
      raise exception 'Questão % sem resposta.', i + 1;
    end if;
    if v_r::text::int = (v_prova.questoes -> i ->> 'c')::int then
      v_acertos := v_acertos + 1;
    end if;
  end loop;
  v_min := ceil(v_total * v_prova.nota_minima - 0.000001)::int;
  return jsonb_build_object('acertos', v_acertos, 'total', v_total, 'aprovado', v_acertos >= v_min,
                            'nota_minima', v_prova.nota_minima, 'minimo_acertos', v_min);
end;
$function$;

CREATE OR REPLACE FUNCTION public.prova_identificar(p_token text, p_cpf text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  s     public.prova_sessoes;
  v_cpf text := regexp_replace(coalesce(p_cpf, ''), '\D', '', 'g');
  v_op  jsonb;
begin
  s := public.prova_sessao_valida(p_token);
  select o into v_op from jsonb_array_elements(s.operadores) as o where o ->> 'cpf' = v_cpf;
  if v_op is null then
    raise exception 'CPF não encontrado nesta turma. Confira os números ou fale com o instrutor.' using errcode = 'P0002';
  end if;
  return jsonb_build_object('primeiro_nome', split_part(v_op ->> 'nome', ' ', 1));
end;
$function$;

CREATE OR REPLACE FUNCTION public.prova_publica(p_token text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  s public.prova_sessoes;
  v public.provas;
begin
  s := public.prova_sessao_valida(p_token);
  select * into v from public.provas where id = s.prova_id;
  return jsonb_build_object(
    'prova_id', v.id,
    'titulo', v.titulo,
    'cliente', s.cliente,
    'data', s.data_treinamento,
    'expira_em', s.expira_em,
    'minimo_acertos', ceil(jsonb_array_length(v.questoes) * v.nota_minima - 0.000001)::int,
    'questoes', (select jsonb_agg(jsonb_build_object('p', q -> 'p', 'a', q -> 'a') order by o)
                   from jsonb_array_elements(v.questoes) with ordinality as x(q, o))
  );
end;
$function$;

CREATE OR REPLACE FUNCTION public.prova_responder(p_token text, p_cpf text, p_respostas jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  s     public.prova_sessoes;
  v_cpf text := regexp_replace(coalesce(p_cpf, ''), '\D', '', 'g');
  v_res jsonb;
begin
  s := public.prova_sessao_valida(p_token);
  if not exists (select 1 from jsonb_array_elements(s.operadores) as o where o ->> 'cpf' = v_cpf) then
    raise exception 'CPF não encontrado nesta turma. Confira os números ou fale com o instrutor.' using errcode = 'P0002';
  end if;
  if (select count(*) from public.prova_tentativas where token = s.token and cpf = v_cpf) >= 50 then
    -- proteção contra uso indevido do link; na prática ninguém chega perto disso
    raise exception 'Limite de tentativas atingido. Fale com o instrutor.';
  end if;
  v_res := public.prova_corrigir(s.prova_id, p_respostas);
  insert into public.prova_tentativas (token, treinamento_id, cpf, prova_id, respostas, acertos, total, aprovado)
  values (s.token, s.treinamento_id, v_cpf, s.prova_id, p_respostas,
          (v_res ->> 'acertos')::int, (v_res ->> 'total')::int, (v_res ->> 'aprovado')::boolean);
  return jsonb_build_object('acertos', v_res -> 'acertos', 'total', v_res -> 'total', 'aprovado', v_res -> 'aprovado',
                            'minimo_acertos', v_res -> 'minimo_acertos');
end;
$function$;

CREATE OR REPLACE FUNCTION public.prova_resultados(p_treinamento uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select coalesce(jsonb_agg(r order by r ->> 'cpf'), '[]'::jsonb)
  from (
    select distinct on (t.cpf)
           jsonb_build_object('cpf', t.cpf, 'tentativa_id', t.id, 'prova_id', t.prova_id, 'respostas', t.respostas,
                              'acertos', t.acertos, 'total', t.total, 'aprovado', t.aprovado, 'em', t.criada_em,
                              'tentativas', count(*) over (partition by t.cpf),
                              'assinatura_em', (select a.criada_em from public.prova_assinaturas a
                                                 where a.token = t.token and a.cpf = t.cpf)) as r
    from public.prova_tentativas t
    join public.prova_sessoes s on s.token = t.token
    where s.treinamento_id = p_treinamento
      and s.instrutor_id = auth.uid()
    order by t.cpf, t.aprovado desc, t.acertos desc, t.criada_em desc
  ) x;
$function$;

CREATE OR REPLACE FUNCTION public.prova_sessao_valida(p_token text)
 RETURNS prova_sessoes
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  s public.prova_sessoes;
begin
  select * into s from public.prova_sessoes where token = btrim(coalesce(p_token, '')) and expira_em > now();
  if not found then
    raise exception 'Link da prova inválido ou vencido. Peça ao instrutor para mostrar o QR code de novo.' using errcode = 'P0002';
  end if;
  return s;
end;
$function$;

CREATE OR REPLACE FUNCTION public.registrar_treinamento(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_uid      uuid := auth.uid();
  v_perfil   public.perfis;
  v_id       uuid;
  v_exist    public.treinamentos;
  v_prefixo  text;
  v_cliente  text;
  v_local    text;
  v_cidade   text;
  v_uf       text;
  v_data     date;
  v_noaparelho timestamptz;
  v_email    text;
  v_emails   text[];
  v_item     jsonb;
  v_txt      text;
  v_cpf      text;
  v_ordem    int;
  v_linhas   int;
  v_cpfs     text[] := '{}';
  v_nfotos   int;
  v_nparts   int;
  v_av       jsonb;
  v_avals    jsonb := '[]'::jsonb;
  v_modo     text;
  v_res      jsonb;
  v_tent     public.prova_tentativas;
  v_em       timestamptz;
  v_dec      boolean;
begin
  if v_uid is null then
    raise exception 'Sessão expirada. Entre novamente.' using errcode = '28000';
  end if;

  select * into v_perfil from public.perfis where id = v_uid and ativo;
  if not found then
    raise exception 'Usuário sem permissão para registrar treinamentos.' using errcode = '42501';
  end if;

  if p is null or jsonb_typeof(p) <> 'object' then
    raise exception 'Dados do treinamento ausentes.';
  end if;

  v_id := (p ->> 'id')::uuid;
  if v_id is null then
    raise exception 'Identificador do treinamento ausente.';
  end if;

  -- Idempotência: mesmo id já registrado pelo mesmo usuário = sucesso, sem duplicar
  select * into v_exist from public.treinamentos where id = v_id;
  if found then
    if v_exist.instrutor_id <> v_uid then
      raise exception 'Identificador de treinamento já utilizado.' using errcode = '42501';
    end if;
    return jsonb_build_object('ok', true, 'id', v_id, 'ja_existia', true);
  end if;

  v_prefixo  := v_uid::text || '/' || v_id::text || '/';
  v_cliente  := nullif(btrim(p ->> 'cliente'), '');
  v_local    := nullif(btrim(p ->> 'local'), '');
  v_cidade   := nullif(btrim(p ->> 'cidade'), '');
  v_uf       := upper(nullif(btrim(p ->> 'uf'), ''));
  v_data     := (p ->> 'data')::date;
  v_noaparelho := nullif(p ->> 'criado_no_aparelho_em', '')::timestamptz;

  if v_cliente is null then raise exception 'Informe o cliente.'; end if;
  if v_local   is null then raise exception 'Informe o local do treinamento.'; end if;
  if v_cidade  is null then raise exception 'Informe a cidade.'; end if;
  if v_uf      is null then raise exception 'Informe a UF.'; end if;
  if v_data    is null then raise exception 'Informe a data do treinamento.'; end if;
  -- E-mails do cliente: aceita vários (separados por vírgula, ponto e vírgula ou espaço)
  select coalesce(array_agg(e order by o), '{}'::text[]) into v_emails
  from (select lower(x) as e, min(ord) as o
          from regexp_split_to_table(coalesce(p ->> 'email_cliente', ''), '[[:space:],;]+') with ordinality as t(x, ord)
         where x <> ''
         group by lower(x)) s;
  if cardinality(v_emails) > 10 then raise exception 'Informe no máximo 10 e-mails do cliente.'; end if;
  foreach v_txt in array v_emails loop
    if v_txt !~* '^[^@[:space:],;]+@[^@[:space:],;]+\.[^@[:space:],;]+$' then raise exception 'E-mail do cliente inválido: %', v_txt; end if;
  end loop;
  v_email := nullif(array_to_string(v_emails, ', '), '');

  if jsonb_typeof(p -> 'fabricantes') is distinct from 'array'
     or not exists (select 1 from jsonb_array_elements_text(p -> 'fabricantes') as x where btrim(x) <> '') then
    raise exception 'Informe ao menos um fabricante.';
  end if;
  if jsonb_typeof(p -> 'maquinas') is distinct from 'array'
     or not exists (select 1 from jsonb_array_elements_text(p -> 'maquinas') as x where btrim(x) <> '') then
    raise exception 'Informe ao menos uma máquina/modelo.';
  end if;

  -- Fotos: de 3 a 6, todas já presentes no Storage, dentro da pasta deste treinamento
  if jsonb_typeof(p -> 'fotos') is distinct from 'array' then
    raise exception 'Envie as fotos do treinamento.';
  end if;
  v_nfotos := jsonb_array_length(p -> 'fotos');
  if v_nfotos < 3 or v_nfotos > 6 then
    raise exception 'Envie de 3 a 6 fotos (recebidas: %).', v_nfotos;
  end if;
  for v_txt in select jsonb_array_elements_text(p -> 'fotos') loop
    if v_txt is null or left(v_txt, length(v_prefixo || 'fotos/')) <> v_prefixo || 'fotos/' then
      raise exception 'Caminho de foto inválido.';
    end if;
    if not exists (select 1 from storage.objects o where o.bucket_id = 'treinamentos' and o.name = v_txt) then
      raise exception 'Foto ainda não enviada ao servidor: %', v_txt;
    end if;
  end loop;

  -- Participantes
  if jsonb_typeof(p -> 'participantes') is distinct from 'array' or jsonb_array_length(p -> 'participantes') = 0 then
    raise exception 'Informe ao menos um operador.';
  end if;
  v_nparts := jsonb_array_length(p -> 'participantes');
  if v_nparts > 200 then
    raise exception 'Máximo de 200 operadores por treinamento.';
  end if;
  v_ordem := 0;
  for v_item in select jsonb_array_elements(p -> 'participantes') loop
    v_ordem := v_ordem + 1;
    if coalesce(btrim(v_item ->> 'nome'), '') !~ '\S+\s+\S+' then
      raise exception 'Operador %: informe o nome completo.', v_ordem;
    end if;
    v_cpf := regexp_replace(coalesce(v_item ->> 'cpf', ''), '\D', '', 'g');
    if not public.cpf_valido(v_cpf) then
      raise exception 'Operador %: CPF inválido.', v_ordem;
    end if;
    if v_cpf = any (v_cpfs) then
      raise exception 'Operador %: CPF repetido no treinamento.', v_ordem;
    end if;
    v_cpfs := v_cpfs || v_cpf;
    v_txt := v_item ->> 'assinatura_path';
    if v_txt is null or left(v_txt, length(v_prefixo || 'assinaturas/')) <> v_prefixo || 'assinaturas/' then
      raise exception 'Operador %: caminho da assinatura inválido.', v_ordem;
    end if;
    if not exists (select 1 from storage.objects o where o.bucket_id = 'treinamentos' and o.name = v_txt) then
      raise exception 'Operador %: assinatura ainda não enviada ao servidor.', v_ordem;
    end if;

    -- Avaliação (prova)
    v_av := v_item -> 'avaliacao';
    if v_av is null or jsonb_typeof(v_av) = 'null' then
      v_avals := v_avals || 'null'::jsonb;  -- versão antiga do app: sem prova, aprovado
      continue;
    end if;
    if jsonb_typeof(v_av) <> 'object' then
      raise exception 'Operador %: avaliação inválida.', v_ordem;
    end if;
    v_modo := v_av ->> 'modo';
    if v_modo is null or v_modo not in ('qr', 'papel', 'instrutor') then
      raise exception 'Operador %: forma de avaliação inválida.', v_ordem;
    end if;
    if v_av -> 'decisao_instrutor' is null or jsonb_typeof(v_av -> 'decisao_instrutor') = 'null' then
      v_dec := null;
    elsif jsonb_typeof(v_av -> 'decisao_instrutor') = 'boolean' then
      v_dec := (v_av ->> 'decisao_instrutor')::boolean;
    else
      raise exception 'Operador %: decisão do instrutor inválida.', v_ordem;
    end if;
    begin
      v_em := nullif(v_av ->> 'em', '')::timestamptz;
    exception when others then
      v_em := null;
    end;

    if v_modo = 'instrutor' then
      if v_dec is null then
        raise exception 'Operador %: informe se foi aprovado ou reprovado.', v_ordem;
      end if;
      v_avals := v_avals || jsonb_build_array(jsonb_build_object(
        'modo', 'instrutor', 'decisao_instrutor', v_dec, 'aprovado', v_dec, 'em', v_em));
      continue;
    end if;

    -- qr / papel: comprovante obrigatório, já enviado
    v_txt := v_av ->> 'comprovante_path';
    if v_txt is null or left(v_txt, length(v_prefixo || 'provas/')) <> v_prefixo || 'provas/' then
      raise exception 'Operador %: caminho do comprovante da prova inválido.', v_ordem;
    end if;
    if not exists (select 1 from storage.objects o where o.bucket_id = 'treinamentos' and o.name = v_txt) then
      raise exception 'Operador %: comprovante da prova ainda não enviado ao servidor.', v_ordem;
    end if;

    if v_modo = 'qr' then
      select t.* into v_tent
        from public.prova_tentativas t
        join public.prova_sessoes s on s.token = t.token
       where t.id = nullif(v_av ->> 'tentativa_id', '')::uuid
         and t.treinamento_id = v_id
         and s.instrutor_id = v_uid
         and t.cpf = v_cpf;
      if not found then
        raise exception 'Operador %: resultado da prova pelo QR code não encontrado.', v_ordem;
      end if;
      v_res := public.prova_corrigir(v_tent.prova_id, v_tent.respostas);
      v_avals := v_avals || jsonb_build_array(jsonb_build_object(
        'modo', 'qr', 'prova_id', v_tent.prova_id, 'respostas', v_tent.respostas,
        'acertos', (v_res ->> 'acertos')::int, 'total', (v_res ->> 'total')::int, 'nota_minima', v_res -> 'nota_minima',
        'decisao_instrutor', v_dec, 'aprovado', coalesce(v_dec, (v_res ->> 'aprovado')::boolean),
        'tentativa_id', v_tent.id, 'em', v_tent.criada_em, 'comprovante_path', v_txt));
    else
      v_res := public.prova_corrigir(v_av ->> 'prova_id', v_av -> 'respostas'); -- corrige de novo aqui; não confia na nota do aparelho
      v_avals := v_avals || jsonb_build_array(jsonb_build_object(
        'modo', 'papel', 'prova_id', v_av ->> 'prova_id', 'respostas', v_av -> 'respostas',
        'acertos', (v_res ->> 'acertos')::int, 'total', (v_res ->> 'total')::int, 'nota_minima', v_res -> 'nota_minima',
        'decisao_instrutor', v_dec, 'aprovado', coalesce(v_dec, (v_res ->> 'aprovado')::boolean),
        'em', v_em, 'comprovante_path', v_txt));
    end if;
  end loop;

  -- Gravação
  insert into public.treinamentos (id, instrutor_id, instrutor_nome, cliente, local_treinamento, cidade, uf, data_treinamento, criado_no_aparelho_em, email_cliente)
  values (v_id, v_uid, v_perfil.nome, v_cliente, v_local, v_cidade, v_uf, v_data, v_noaparelho, v_email)
  on conflict (id) do nothing;
  get diagnostics v_linhas = row_count;
  if v_linhas = 0 then
    return jsonb_build_object('ok', true, 'id', v_id, 'ja_existia', true);
  end if;

  insert into public.clientes (nome) values (v_cliente) on conflict do nothing;

  insert into public.fabricantes (nome)
  select distinct on (lower(btrim(x))) btrim(x)
  from jsonb_array_elements_text(p -> 'fabricantes') as x
  where btrim(x) <> ''
  on conflict do nothing;

  insert into public.maquinas (modelo)
  select distinct on (lower(btrim(x))) btrim(x)
  from jsonb_array_elements_text(p -> 'maquinas') as x
  where btrim(x) <> ''
  on conflict do nothing;

  insert into public.treinamento_fabricantes (treinamento_id, fabricante_id)
  select v_id, f.id
  from public.fabricantes f
  where lower(btrim(f.nome)) in (select lower(btrim(x)) from jsonb_array_elements_text(p -> 'fabricantes') as x)
  on conflict do nothing;

  insert into public.treinamento_maquinas (treinamento_id, maquina_id)
  select v_id, m.id
  from public.maquinas m
  where lower(btrim(m.modelo)) in (select lower(btrim(x)) from jsonb_array_elements_text(p -> 'maquinas') as x)
  on conflict do nothing;

  insert into public.fotos (treinamento_id, ordem, storage_path)
  select v_id, t.ord::int, t.caminho
  from jsonb_array_elements_text(p -> 'fotos') with ordinality as t(caminho, ord);

  insert into public.participantes (treinamento_id, ordem, nome, cpf, funcao, assinatura_path, aprovado)
  select v_id,
         t.ord::int,
         btrim(t.e ->> 'nome'),
         regexp_replace(t.e ->> 'cpf', '\D', '', 'g'),
         nullif(btrim(t.e ->> 'funcao'), ''),
         t.e ->> 'assinatura_path',
         coalesce((v_avals -> (t.ord::int - 1) ->> 'aprovado')::boolean, true)
  from jsonb_array_elements(p -> 'participantes') with ordinality as t(e, ord);

  insert into public.avaliacoes (participante_id, treinamento_id, modo, prova_id, respostas, acertos, total, nota_minima,
                                 decisao_instrutor, aprovado, tentativa_id, respondida_em, comprovante_path)
  select pa.id, v_id, a ->> 'modo', a ->> 'prova_id', a -> 'respostas', (a ->> 'acertos')::int, (a ->> 'total')::int,
         (a ->> 'nota_minima')::numeric, (a ->> 'decisao_instrutor')::boolean, (a ->> 'aprovado')::boolean, (a ->> 'tentativa_id')::uuid,
         (a ->> 'em')::timestamptz, a ->> 'comprovante_path'
  from jsonb_array_elements(v_avals) with ordinality as x(a, ord)
  join public.participantes pa on pa.treinamento_id = v_id and pa.ordem = x.ord::int
  where jsonb_typeof(a) = 'object';

  return jsonb_build_object('ok', true, 'id', v_id, 'ja_existia', false, 'fotos', v_nfotos, 'participantes', v_nparts,
                            'aprovados', (select count(*) from public.participantes where treinamento_id = v_id and aprovado));
end;
$function$;
