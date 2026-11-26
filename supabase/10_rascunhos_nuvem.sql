-- =====================================================================
-- 10 – Treinamentos em andamento na nuvem (continuar em outro aparelho)
--      + correções de segurança
--
-- O que este script faz:
--   * Tabela RASCUNHOS: cópia, no servidor, do treinamento em andamento de cada instrutor.
--     O app grava aqui alguns segundos depois de cada alteração e baixa nos outros
--     aparelhos do mesmo login. Ver docs/SINCRONIZACAO.md.
--   * Funções rascunho_salvar (com controle de versão) e rascunho_excluir.
--   * Gatilho: quando o treinamento é registrado, o rascunho da nuvem é apagado.
--   * Storage: arquivos só podem ser enviados, trocados ou apagados enquanto o
--     treinamento NÃO foi registrado (antes era possível trocar foto/assinatura
--     de treinamento já enviado). Passa a ser possível apagar arquivos do
--     rascunho (foto removida, assinatura refeita).
--   * prova_assinar: a assinatura feita no celular do operador não pode mais
--     ser sobrescrita por quem tem o link do QR.
--   * agenda_vincular: o instrutor só liga treinamentos aos PRÓPRIOS agendamentos.
--
-- Não apaga nenhum dado existente. Pode ser executado mais de uma vez.
-- Pré-requisito: scripts anteriores instalados (inclusive o 09).
-- Rodar no SQL Editor do Supabase (usuário postgres). Execute o arquivo inteiro.
-- =====================================================================

do $$
begin
  if to_regclass('public.treinamentos') is null or to_regclass('public.perfis') is null then
    raise exception 'Banco sem as tabelas do app (treinamentos/perfis). Confira se está no projeto certo.';
  end if;
  if to_regclass('public.agendamentos') is null then
    raise exception 'Rode antes o 09_agenda_avisos_admin.sql (tabela agendamentos não encontrada).';
  end if;
  if to_regclass('public.prova_assinaturas') is null or to_regclass('storage.objects') is null then
    raise exception 'Banco sem prova_assinaturas ou storage.objects. Confira se está no projeto certo.';
  end if;
end $$;

begin;

-- ---------------------------------------------------------------------
-- 1. Rascunhos na nuvem
-- ---------------------------------------------------------------------
create table if not exists public.rascunhos (
  id            uuid primary key,                       -- mesmo id do treinamento (gerado no aparelho)
  instrutor_id  uuid not null default auth.uid() references public.perfis (id) on delete cascade,
  dados         jsonb not null check (jsonb_typeof(dados) = 'object'),
  versao        int not null default 1 check (versao > 0),
  situacao      text not null default 'rascunho' check (situacao in ('rascunho', 'finalizado')),
  aparelho      text check (aparelho is null or length(aparelho) <= 80),
  criado_em     timestamptz not null default now(),
  atualizado_em timestamptz not null default now()
);
create index if not exists rascunhos_instrutor_idx on public.rascunhos (instrutor_id, atualizado_em desc);

alter table public.rascunhos enable row level security;
revoke all on public.rascunhos from anon, authenticated;
grant select on public.rascunhos to authenticated;   -- gravação só pelas funções abaixo

drop policy if exists rascunhos_leitura on public.rascunhos;
create policy rascunhos_leitura on public.rascunhos for select to authenticated
  using (instrutor_id = auth.uid() or public.is_admin());

-- Grava o rascunho com controle de versão (concorrência otimista).
-- p: { id, dados, versao_base, situacao, aparelho }
--   versao_base = versão que o aparelho tinha ao começar a editar (0 = ainda não estava na nuvem)
-- Respostas:
--   { ok: true,  versao, atualizado_em }                   gravado
--   { ok: true,  ja_enviado: true }                        treinamento já registrado; nada a fazer
--   { ok: false, conflito: true, versao, aparelho, ... }   alterado em outro aparelho
--   { ok: false, removido: true }                          descartado em outro aparelho
create or replace function public.rascunho_salvar(p jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid   uuid := auth.uid();
  v_id    uuid;
  v_base  int;
  v_sit   text := coalesce(nullif(btrim(p ->> 'situacao'), ''), 'rascunho');
  v_ap    text := left(nullif(btrim(coalesce(p ->> 'aparelho', '')), ''), 80);
  v_dados jsonb := p -> 'dados';
  r       public.rascunhos;
begin
  if v_uid is null then
    raise exception 'Sessão expirada. Entre novamente.' using errcode = '28000';
  end if;
  if not exists (select 1 from public.perfis where id = v_uid and ativo) then
    raise exception 'Usuário sem permissão.' using errcode = '42501';
  end if;
  begin
    v_id   := (p ->> 'id')::uuid;
    v_base := coalesce(nullif(p ->> 'versao_base', '')::int, 0);
  exception when others then
    raise exception 'Identificador ou versão do rascunho inválidos.' using errcode = '22023';
  end;
  if v_id is null then
    raise exception 'Identificador do treinamento ausente.' using errcode = '22023';
  end if;
  if v_dados is null or jsonb_typeof(v_dados) <> 'object' then
    raise exception 'Dados do rascunho ausentes.' using errcode = '22023';
  end if;
  if octet_length(v_dados::text) > 524288 then
    raise exception 'Rascunho grande demais para a nuvem (limite de 512 KB).' using errcode = '22023';
  end if;
  if v_sit not in ('rascunho', 'finalizado') then
    raise exception 'Situação do rascunho inválida.' using errcode = '22023';
  end if;

  -- Já registrado: o rascunho não serve mais
  if exists (select 1 from public.treinamentos where id = v_id) then
    delete from public.rascunhos where id = v_id and instrutor_id = v_uid;
    return jsonb_build_object('ok', true, 'ja_enviado', true);
  end if;

  select * into r from public.rascunhos where id = v_id for update;

  if not found then
    if v_base > 0 then
      return jsonb_build_object('ok', false, 'removido', true);
    end if;
    if (select count(*) from public.rascunhos where instrutor_id = v_uid) >= 50 then
      raise exception 'Limite de 50 treinamentos em andamento na nuvem. Envie ou descarte algum.' using errcode = 'P0001';
    end if;
    insert into public.rascunhos (id, instrutor_id, dados, versao, situacao, aparelho)
    values (v_id, v_uid, v_dados, 1, v_sit, v_ap)
    on conflict (id) do nothing
    returning * into r;
    if not found then
      -- outro aparelho criou no mesmo instante
      select * into r from public.rascunhos where id = v_id;
      if r.instrutor_id <> v_uid then
        raise exception 'Treinamento pertence a outro instrutor.' using errcode = '42501';
      end if;
      return jsonb_build_object('ok', false, 'conflito', true, 'versao', r.versao, 'aparelho', r.aparelho,
                                'situacao', r.situacao, 'atualizado_em', r.atualizado_em);
    end if;
    return jsonb_build_object('ok', true, 'versao', r.versao, 'atualizado_em', r.atualizado_em);
  end if;

  if r.instrutor_id <> v_uid then
    raise exception 'Treinamento pertence a outro instrutor.' using errcode = '42501';
  end if;
  if r.versao <> v_base then
    return jsonb_build_object('ok', false, 'conflito', true, 'versao', r.versao, 'aparelho', r.aparelho,
                              'situacao', r.situacao, 'atualizado_em', r.atualizado_em);
  end if;

  update public.rascunhos
     set dados = v_dados, versao = r.versao + 1, situacao = v_sit, aparelho = v_ap, atualizado_em = now()
   where id = v_id
  returning * into r;
  return jsonb_build_object('ok', true, 'versao', r.versao, 'atualizado_em', r.atualizado_em);
end;
$$;

-- Instrutor descarta o treinamento em andamento (o app apaga os arquivos antes)
create or replace function public.rascunho_excluir(p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  n int;
begin
  if auth.uid() is null then
    raise exception 'Sessão expirada. Entre novamente.' using errcode = '28000';
  end if;
  delete from public.rascunhos where id = p_id and instrutor_id = auth.uid();
  get diagnostics n = row_count;
  return jsonb_build_object('ok', true, 'removido', n > 0);
end;
$$;

-- Treinamento registrado: apaga o rascunho correspondente
create or replace function public.rascunhos_apos_registro()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.rascunhos where id = new.id;
  return new;
end;
$$;

drop trigger if exists rascunhos_apos_registro_trg on public.treinamentos;
create trigger rascunhos_apos_registro_trg
  after insert on public.treinamentos
  for each row execute function public.rascunhos_apos_registro();

-- ---------------------------------------------------------------------
-- 2. Storage: arquivos de treinamento registrado ficam travados
-- ---------------------------------------------------------------------
-- O 2º nível da pasta é o id do treinamento: <uid>/<treinamento>/fotos/01.jpg
create or replace function public.treinamento_registrado(p_id text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when p_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      then exists (select 1 from public.treinamentos where id = p_id::uuid)
    else false
  end;
$$;

drop policy if exists treinamentos_arquivos_insert on storage.objects;
create policy treinamentos_arquivos_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'treinamentos'
              and (storage.foldername(name))[1] = auth.uid()::text
              and not public.treinamento_registrado((storage.foldername(name))[2]));

drop policy if exists treinamentos_arquivos_update on storage.objects;
create policy treinamentos_arquivos_update on storage.objects for update to authenticated
  using (bucket_id = 'treinamentos'
         and (storage.foldername(name))[1] = auth.uid()::text
         and not public.treinamento_registrado((storage.foldername(name))[2]))
  with check (bucket_id = 'treinamentos'
              and (storage.foldername(name))[1] = auth.uid()::text
              and not public.treinamento_registrado((storage.foldername(name))[2]));

drop policy if exists treinamentos_arquivos_delete on storage.objects;
create policy treinamentos_arquivos_delete on storage.objects for delete to authenticated
  using (bucket_id = 'treinamentos'
         and (storage.foldername(name))[1] = auth.uid()::text
         and not public.treinamento_registrado((storage.foldername(name))[2]));

-- ---------------------------------------------------------------------
-- 3. Correções de segurança
-- ---------------------------------------------------------------------

-- prova_assinar: a primeira assinatura vale; repetir o envio (ex.: internet caiu
-- na resposta) devolve sucesso sem trocar nada. Para refazer, o instrutor colhe
-- a assinatura no aparelho dele (essa vale sobre a do celular).
create or replace function public.prova_assinar(p_token text, p_cpf text, p_png text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  s     public.prova_sessoes;
  v_cpf text := regexp_replace(coalesce(p_cpf, ''), '\D', '', 'g');
  v_png bytea;
  v_em  timestamptz := now();
  v_ja  timestamptz;
begin
  s := public.prova_sessao_valida(p_token);
  if not exists (select 1 from jsonb_array_elements(s.operadores) as o where o ->> 'cpf' = v_cpf) then
    raise exception 'CPF não encontrado nesta turma. Confira os números ou fale com o instrutor.' using errcode = 'P0002';
  end if;
  if not exists (select 1 from public.prova_tentativas where token = s.token and cpf = v_cpf) then
    raise exception 'Envie a prova antes de assinar.';
  end if;
  select criada_em into v_ja from public.prova_assinaturas where token = s.token and cpf = v_cpf;
  if found then
    return jsonb_build_object('ok', true, 'em', v_ja, 'ja_existia', true);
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
  on conflict (token, cpf) do nothing;
  if not found then
    select criada_em into v_ja from public.prova_assinaturas where token = s.token and cpf = v_cpf;
    return jsonb_build_object('ok', true, 'em', v_ja, 'ja_existia', true);
  end if;
  return jsonb_build_object('ok', true, 'em', v_em);
end;
$$;

-- agenda_vincular: o agendamento precisa ser do próprio instrutor (admin pode qualquer um)
create or replace function public.agenda_vincular(p jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid   uuid := auth.uid();
  v_tid   uuid;
  v_aid   uuid;
  v_dono  uuid;
  v_instr uuid;
begin
  if v_uid is null then
    raise exception 'Sessão expirada. Entre novamente.' using errcode = '28000';
  end if;
  begin
    v_tid := nullif(p ->> 'treinamento_id', '')::uuid;
    v_aid := nullif(p ->> 'agendamento_id', '')::uuid;
  exception when others then
    return jsonb_build_object('ok', false, 'motivo', 'identificador inválido');
  end;
  if v_tid is null or v_aid is null then
    return jsonb_build_object('ok', false, 'motivo', 'dados incompletos');
  end if;

  select instrutor_id into v_dono from public.treinamentos where id = v_tid;
  if not found then
    return jsonb_build_object('ok', false, 'motivo', 'treinamento não encontrado');
  end if;
  if v_dono <> v_uid and not public.is_admin() then
    return jsonb_build_object('ok', false, 'motivo', 'treinamento de outro instrutor');
  end if;
  select instrutor_id into v_instr from public.agendamentos where id = v_aid;
  if not found then
    return jsonb_build_object('ok', false, 'motivo', 'agendamento não encontrado');
  end if;
  if v_instr <> v_uid and not public.is_admin() then
    return jsonb_build_object('ok', false, 'motivo', 'agendamento de outro instrutor');
  end if;

  update public.treinamentos set agendamento_id = v_aid
   where id = v_tid and agendamento_id is distinct from v_aid;
  update public.agendamentos set status = 'realizado', realizado_em = coalesce(realizado_em, now())
   where id = v_aid and status <> 'realizado';
  return jsonb_build_object('ok', true);
end;
$$;

-- ---------------------------------------------------------------------
-- 4. Permissões das funções
-- ---------------------------------------------------------------------
revoke all on function public.rascunho_salvar(jsonb) from public, anon;
revoke all on function public.rascunho_excluir(uuid) from public, anon;
revoke all on function public.rascunhos_apos_registro() from public, anon, authenticated;
revoke all on function public.treinamento_registrado(text) from public, anon;
grant execute on function public.rascunho_salvar(jsonb) to authenticated;
grant execute on function public.rascunho_excluir(uuid) to authenticated;
grant execute on function public.treinamento_registrado(text) to authenticated;  -- usada nas regras do Storage
-- prova_assinar e agenda_vincular: "create or replace" mantém as permissões que já existiam

commit;

-- Conferência: deve listar a tabela rascunhos e as 4 regras do Storage
select 'tabela' as item, 'rascunhos' as nome where to_regclass('public.rascunhos') is not null
union all
select 'regra Storage', policyname from pg_policies
 where schemaname = 'storage' and tablename = 'objects' and policyname like 'treinamentos_arquivos_%'
order by 1, 2;
