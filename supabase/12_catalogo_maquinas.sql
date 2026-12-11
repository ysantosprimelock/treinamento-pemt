-- =====================================================================
-- 12_catalogo_maquinas.sql  —  Versão 7.3
-- Cadastro de fabricantes e modelos (plataformas e máquinas) pelo painel admin.
-- O app do instrutor baixa a lista ao entrar e usa sem internet.
--
-- Rodar UMA vez no Supabase: SQL Editor > New query > colar tudo > Run.
-- Pode rodar de novo sem problema (não duplica nada e não apaga dados).
-- Depende do 09_agenda_avisos_admin.sql (função exigir_admin).
--
-- O que muda:
--   * fabricantes: colunas "ativo" e "criado_em".
--   * maquinas (modelos): colunas "fabricante_id", "tipo", "ativo" e "criado_em".
--     Os modelos que já existem ficam "sem fabricante" até o admin definir no painel.
--   * Leitura liberada para quem está logado; alteração só pelas funções admin_* abaixo.
--   * Modelo ou fabricante desativado some do app, mas continua nos treinamentos antigos.
--   * O que o instrutor digitar em campo (fora do cadastro) continua sendo aceito no envio
--     e aparece no painel para o admin organizar.
-- =====================================================================

alter table public.fabricantes add column if not exists ativo     boolean     not null default true;
alter table public.fabricantes add column if not exists criado_em timestamptz not null default now();

alter table public.maquinas add column if not exists fabricante_id bigint references public.fabricantes (id) on delete set null;
alter table public.maquinas add column if not exists tipo          text check (tipo is null or length(tipo) <= 40);
alter table public.maquinas add column if not exists ativo         boolean     not null default true;
alter table public.maquinas add column if not exists criado_em     timestamptz not null default now();
create index if not exists maquinas_fabricante_idx on public.maquinas (fabricante_id);

-- Leitura para o app (usuário logado). Nenhuma política de escrita: só as funções abaixo alteram.
alter table public.fabricantes enable row level security;
alter table public.maquinas    enable row level security;
drop policy if exists fabricantes_leitura on public.fabricantes;
create policy fabricantes_leitura on public.fabricantes for select to authenticated using (true);
drop policy if exists maquinas_leitura on public.maquinas;
create policy maquinas_leitura on public.maquinas for select to authenticated using (true);

-- Texto limpo: sem espaços nas pontas nem repetidos
create or replace function public.texto_limpo(p text)
returns text
language sql
immutable
set search_path = ''
as $$
  select nullif(regexp_replace(btrim(coalesce(p, '')), '\s+', ' ', 'g'), '');
$$;

-- ---------------------------------------------------------------------
-- Lista completa para o painel (inclui inativos e quantos treinamentos usam cada um)
-- ---------------------------------------------------------------------
create or replace function public.admin_catalogo()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.exigir_admin();
  return jsonb_build_object(
    'fabricantes', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', f.id, 'nome', f.nome, 'ativo', f.ativo,
               'treinamentos', (select count(*) from public.treinamento_fabricantes tf where tf.fabricante_id = f.id)
             ) order by lower(f.nome))
      from public.fabricantes f), '[]'::jsonb),
    'modelos', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', m.id, 'modelo', m.modelo, 'tipo', m.tipo, 'ativo', m.ativo, 'fabricante_id', m.fabricante_id,
               'treinamentos', (select count(*) from public.treinamento_maquinas tm where tm.maquina_id = m.id)
             ) order by lower(m.modelo))
      from public.maquinas m), '[]'::jsonb)
  );
end;
$$;

-- ---------------------------------------------------------------------
-- Fabricante: criar (sem id) ou alterar (com id). p = { id?, nome, ativo? }
-- ---------------------------------------------------------------------
create or replace function public.admin_fabricante_salvar(p jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id    bigint := nullif(p ->> 'id', '')::bigint;
  v_nome  text   := public.texto_limpo(p ->> 'nome');
  v_ativo boolean := coalesce((p ->> 'ativo')::boolean, true);
begin
  perform public.exigir_admin();
  if v_nome is null then raise exception 'Informe o nome do fabricante.' using errcode = '22023'; end if;
  if length(v_nome) > 60 then raise exception 'Nome do fabricante muito longo (máximo 60 caracteres).' using errcode = '22023'; end if;
  if exists (select 1 from public.fabricantes f where lower(btrim(f.nome)) = lower(v_nome) and (v_id is null or f.id <> v_id)) then
    raise exception 'O fabricante % já está cadastrado.', v_nome using errcode = '23505';
  end if;
  if v_id is null then
    insert into public.fabricantes (nome, ativo) values (v_nome, v_ativo) returning id into v_id;
  else
    update public.fabricantes set nome = v_nome, ativo = v_ativo where id = v_id;
    if not found then raise exception 'Fabricante não encontrado.' using errcode = 'P0002'; end if;
  end if;
  return jsonb_build_object('ok', true, 'id', v_id);
end;
$$;

-- ---------------------------------------------------------------------
-- Modelo: criar ou alterar. p = { id?, modelo, fabricante_id?, tipo?, ativo? }
-- O modelo fica em MAIÚSCULAS, como no app.
-- ---------------------------------------------------------------------
create or replace function public.admin_modelo_salvar(p jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id     bigint  := nullif(p ->> 'id', '')::bigint;
  v_modelo text    := upper(public.texto_limpo(p ->> 'modelo'));
  v_fab    bigint  := nullif(p ->> 'fabricante_id', '')::bigint;
  v_tipo   text    := public.texto_limpo(p ->> 'tipo');
  v_ativo  boolean := coalesce((p ->> 'ativo')::boolean, true);
begin
  perform public.exigir_admin();
  if v_modelo is null then raise exception 'Informe o modelo.' using errcode = '22023'; end if;
  if length(v_modelo) > 60 then raise exception 'Modelo muito longo (máximo 60 caracteres).' using errcode = '22023'; end if;
  if v_tipo is not null and length(v_tipo) > 40 then raise exception 'Tipo muito longo (máximo 40 caracteres).' using errcode = '22023'; end if;
  if v_fab is not null and not exists (select 1 from public.fabricantes f where f.id = v_fab) then
    raise exception 'Fabricante não encontrado.' using errcode = 'P0002';
  end if;
  if exists (select 1 from public.maquinas m where lower(btrim(m.modelo)) = lower(v_modelo) and (v_id is null or m.id <> v_id)) then
    raise exception 'O modelo % já está cadastrado.', v_modelo using errcode = '23505';
  end if;
  if v_id is null then
    insert into public.maquinas (modelo, fabricante_id, tipo, ativo) values (v_modelo, v_fab, v_tipo, v_ativo) returning id into v_id;
  else
    update public.maquinas set modelo = v_modelo, fabricante_id = v_fab, tipo = v_tipo, ativo = v_ativo where id = v_id;
    if not found then raise exception 'Modelo não encontrado.' using errcode = 'P0002'; end if;
  end if;
  return jsonb_build_object('ok', true, 'id', v_id);
end;
$$;

-- ---------------------------------------------------------------------
-- Excluir: só o que nunca foi usado em treinamento (o resto se desativa).
-- p_tipo = 'fabricante' | 'modelo'
-- ---------------------------------------------------------------------
create or replace function public.admin_catalogo_excluir(p_tipo text, p_id bigint)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.exigir_admin();
  if p_tipo = 'fabricante' then
    if exists (select 1 from public.treinamento_fabricantes tf where tf.fabricante_id = p_id) then
      raise exception 'Este fabricante já foi usado em treinamentos. Desative em vez de excluir.' using errcode = '23503';
    end if;
    update public.maquinas set fabricante_id = null where fabricante_id = p_id;
    delete from public.fabricantes where id = p_id;
  elsif p_tipo = 'modelo' then
    if exists (select 1 from public.treinamento_maquinas tm where tm.maquina_id = p_id) then
      raise exception 'Este modelo já foi usado em treinamentos. Desative em vez de excluir.' using errcode = '23503';
    end if;
    delete from public.maquinas where id = p_id;
  else
    raise exception 'Tipo inválido.' using errcode = '22023';
  end if;
  if not found then raise exception 'Registro não encontrado.' using errcode = 'P0002'; end if;
  return jsonb_build_object('ok', true);
end;
$$;

revoke all on function public.admin_catalogo() from public, anon;
revoke all on function public.admin_fabricante_salvar(jsonb) from public, anon;
revoke all on function public.admin_modelo_salvar(jsonb) from public, anon;
revoke all on function public.admin_catalogo_excluir(text, bigint) from public, anon;
grant execute on function public.admin_catalogo() to authenticated;
grant execute on function public.admin_fabricante_salvar(jsonb) to authenticated;
grant execute on function public.admin_modelo_salvar(jsonb) to authenticated;
grant execute on function public.admin_catalogo_excluir(text, bigint) to authenticated;
grant select on public.fabricantes, public.maquinas to authenticated;

-- Conferência: deve mostrar as colunas novas
select 'fabricantes' as tabela, count(*) as registros, count(*) filter (where ativo) as ativos from public.fabricantes
union all
select 'maquinas', count(*), count(*) filter (where ativo) from public.maquinas;
