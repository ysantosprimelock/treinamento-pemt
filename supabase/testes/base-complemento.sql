-- Complemento do base-esquema.sql para os testes do SQL 10 (Postgres local).
-- Recria, de forma reduzida, o que existe no banco real e não está no base-esquema:
-- Storage do Supabase, tabelas da prova pelo QR, ligações de fabricantes/máquinas
-- e colunas usadas pelas funções de produção. NÃO rode no Supabase.

-- Storage (stub com o essencial: tabela de objetos e foldername)
create table storage.buckets (id text primary key, name text, public boolean default false);
create table storage.objects (
  id uuid primary key default gen_random_uuid(),
  bucket_id text references storage.buckets (id),
  name text not null,
  owner uuid default auth.uid(),
  unique (bucket_id, name)
);
create function storage.foldername(name text) returns text[] language plpgsql immutable as $$
declare p text[];
begin
  p := string_to_array(name, '/');
  return p[1:array_length(p, 1) - 1];
end $$;
grant usage on schema storage to authenticated, anon;
grant select, insert, update, delete on storage.objects to authenticated;
alter table storage.objects enable row level security;
insert into storage.buckets values ('treinamentos', 'treinamentos', false);
-- Regras do Storage como estão em produção (antes do SQL 10)
create policy treinamentos_arquivos_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'treinamentos' and (storage.foldername(name))[1] = auth.uid()::text);
create policy treinamentos_arquivos_select on storage.objects for select to authenticated
  using (bucket_id = 'treinamentos' and ((storage.foldername(name))[1] = auth.uid()::text or public.is_admin()));
create policy treinamentos_arquivos_update on storage.objects for update to authenticated
  using (bucket_id = 'treinamentos' and (storage.foldername(name))[1] = auth.uid()::text)
  with check (bucket_id = 'treinamentos' and (storage.foldername(name))[1] = auth.uid()::text);

-- Colunas usadas por registrar_treinamento e pelas funções de Drive/certificado
alter table public.treinamentos add column criado_no_aparelho_em timestamptz,
  add column drive_tentativas int not null default 0, add column drive_lock_ate timestamptz,
  add column drive_proxima_tentativa timestamptz, add column drive_erro text, add column drive_pasta_url text,
  add column drive_pdf_url text, add column drive_processado_em timestamptz,
  add column cert_status text not null default 'pendente', add column cert_tentativas int not null default 0,
  add column cert_lock_ate timestamptz, add column cert_proxima_tentativa timestamptz, add column cert_erro text,
  add column cert_pasta_url text, add column cert_email_enviado_em timestamptz, add column cert_processado_em timestamptz;
alter table public.participantes add column aprovado boolean not null default true, add column cert_url text;

create table public.treinamento_fabricantes (treinamento_id uuid references public.treinamentos (id) on delete cascade,
  fabricante_id bigint references public.fabricantes (id), primary key (treinamento_id, fabricante_id));
create table public.treinamento_maquinas (treinamento_id uuid references public.treinamentos (id) on delete cascade,
  maquina_id bigint references public.maquinas (id), primary key (treinamento_id, maquina_id));

-- Prova pelo QR code
create table public.prova_sessoes (
  token text primary key, treinamento_id uuid unique not null, instrutor_id uuid not null references public.perfis (id),
  prova_id text references public.provas (id), cliente text, data_treinamento date, operadores jsonb not null default '[]',
  expira_em timestamptz not null, criada_em timestamptz not null default now(), atualizada_em timestamptz not null default now());
create table public.prova_tentativas (
  id uuid primary key default gen_random_uuid(), token text not null references public.prova_sessoes (token),
  treinamento_id uuid not null, cpf text not null, prova_id text, respostas jsonb, acertos int, total int, aprovado boolean,
  criada_em timestamptz not null default now());
create table public.prova_assinaturas (token text references public.prova_sessoes (token), cpf text, png bytea not null,
  criada_em timestamptz not null default now(), primary key (token, cpf));
alter table public.prova_sessoes enable row level security;
alter table public.prova_tentativas enable row level security;
alter table public.prova_assinaturas enable row level security;
