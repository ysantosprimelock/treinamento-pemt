#!/usr/bin/env bash
# Testa o 10_rascunhos_nuvem.sql num PostgreSQL local descartável.
# Uso: PGHOST=/tmp/pg PGPORT=5499 PGUSER=postgres bash supabase/testes/rodar-sql10.sh
# (precisa de um PostgreSQL 15+ local; o banco "pemt_teste" é apagado e recriado)
set -euo pipefail
cd "$(dirname "$0")/../.."
DB=pemt_teste
psql -q -d postgres -c "drop database if exists $DB" -c "drop role if exists anon, authenticated, service_role" -c "create database $DB"
run() { psql -q -v ON_ERROR_STOP=1 -d "$DB" -f "$1" > /dev/null; }
run supabase/testes/base-esquema.sql
run supabase/testes/base-complemento.sql
run supabase/testes/funcoes-producao.sql
run supabase/09_agenda_avisos_admin.sql
run supabase/10_rascunhos_nuvem.sql
run supabase/10_rascunhos_nuvem.sql   # rodar duas vezes não pode dar erro
psql -q -v ON_ERROR_STOP=1 -d "$DB" -f supabase/testes/rascunhos.test.sql 2>&1 >/dev/null | sed 's/^psql:[^:]*:[0-9]*: NOTICE:  //'
