// Supabase falso com estado compartilhado entre "aparelhos" (para os testes da sincronização).
// Reproduz o comportamento das funções do SQL 10 (rascunho_salvar / rascunho_excluir / gatilho)
// e de registrar_treinamento (idempotente, apaga o rascunho). As regras reais são testadas
// à parte em PostgreSQL (supabase/testes/rascunhos.test.sql).

export function criarServidor() {
  const srv = {
    rascunhos: new Map(),     // id -> { id, instrutor_id, dados, versao, situacao, aparelho, atualizado_em }
    treinamentos: new Map(),  // id -> { id, instrutor_id, payload }
    storage: new Map(),       // caminho -> Blob
    relogio: Date.parse('2026-11-26T12:00:00Z'),
    chamadas: []
  };
  const iso = () => new Date((srv.relogio += 1000)).toISOString();
  const copia = v => structuredClone(v);

  function rascunhoSalvar(uid, p) {
    const base = p.versao_base || 0;
    if (srv.treinamentos.has(p.id)) { srv.rascunhos.delete(p.id); return { ok: true, ja_enviado: true }; }
    const r = srv.rascunhos.get(p.id);
    if (!r) {
      if (base > 0) return { ok: false, removido: true };
      const novo = { id: p.id, instrutor_id: uid, dados: copia(p.dados), versao: 1, situacao: p.situacao, aparelho: p.aparelho, atualizado_em: iso() };
      srv.rascunhos.set(p.id, novo);
      return { ok: true, versao: 1, atualizado_em: novo.atualizado_em };
    }
    if (r.instrutor_id !== uid) return { erro: { code: '42501', message: 'Treinamento pertence a outro instrutor.' } };
    if (r.versao !== base) return { ok: false, conflito: true, versao: r.versao, aparelho: r.aparelho, situacao: r.situacao, atualizado_em: r.atualizado_em };
    Object.assign(r, { dados: copia(p.dados), versao: r.versao + 1, situacao: p.situacao, aparelho: p.aparelho, atualizado_em: iso() });
    return { ok: true, versao: r.versao, atualizado_em: r.atualizado_em };
  }

  // Cliente de um aparelho: { uid, online }
  srv.cliente = (uid, opcoes = {}) => {
    const ap = { uid, online: true, ...opcoes };
    const semRede = () => ({ data: null, error: { message: 'Failed to fetch' } });
    function consulta(tabela) {
      const filtros = [];
      const linhas = () => {
        let l = tabela === 'rascunhos' ? [...srv.rascunhos.values()].filter(r => r.instrutor_id === ap.uid)
          : tabela === 'treinamentos' ? [...srv.treinamentos.values()].filter(r => r.instrutor_id === ap.uid)
          : tabela === 'perfis' ? [{ id: ap.uid, nome: 'INSTRUTOR TESTE' }] : [];
        for (const [c, v] of filtros) l = l.filter(r => r[c] === v);
        return l.map(copia);
      };
      const b = {
        select: () => b,
        eq: (c, v) => { filtros.push([c, v]); return b; },
        order: () => b,
        maybeSingle: async () => (ap.online ? { data: linhas()[0] || null, error: null } : semRede()),
        then: (ok, no) => Promise.resolve(ap.online ? { data: linhas(), error: null } : semRede()).then(ok, no)
      };
      return b;
    }
    return {
      _ap: ap,
      auth: { getSession: async () => ({ data: { session: ap.uid ? { user: { id: ap.uid, email: 'teste@x' } } : null } }) },
      from: consulta,
      storage: {
        from: () => ({
          upload: async (caminho, blob) => {
            if (!ap.online) return semRede();
            if (!caminho.startsWith(ap.uid + '/')) return { data: null, error: { message: 'new row violates row-level security policy' } };
            if (srv.treinamentos.has(caminho.split('/')[1])) return { data: null, error: { message: 'new row violates row-level security policy' } };
            if (srv.aoUpload) await srv.aoUpload(caminho);
            srv.storage.set(caminho, blob);
            srv.chamadas.push(['upload', caminho]);
            return { data: { path: caminho }, error: null };
          },
          download: async caminho => {
            if (!ap.online) return semRede();
            const b = srv.storage.get(caminho);
            srv.chamadas.push(['download', caminho]);
            return b ? { data: b, error: null } : { data: null, error: { message: 'Object not found' } };
          },
          remove: async caminhos => {
            if (!ap.online) return semRede();
            for (const c of caminhos) if (c.startsWith(ap.uid + '/') && !srv.treinamentos.has(c.split('/')[1])) srv.storage.delete(c);
            srv.chamadas.push(['remove', ...caminhos]);
            return { data: [], error: null };
          }
        })
      },
      rpc: async (nome, args) => {
        if (!ap.online) return semRede();
        srv.chamadas.push(['rpc', nome]);
        if (nome === 'rascunho_salvar') {
          const r = rascunhoSalvar(ap.uid, args.p);
          return r.erro ? { data: null, error: r.erro } : { data: r, error: null };
        }
        if (nome === 'rascunho_excluir') {
          const r = srv.rascunhos.get(args.p_id);
          const ok = !!r && r.instrutor_id === ap.uid;
          if (ok) srv.rascunhos.delete(args.p_id);
          return { data: { ok: true, removido: ok }, error: null };
        }
        if (nome === 'registrar_treinamento') {
          const p = args.p;
          for (const c of [...p.fotos, ...p.participantes.map(x => x.assinatura_path)]) {
            if (!srv.storage.has(c)) return { data: null, error: { code: 'P0001', message: 'Arquivo ainda não enviado: ' + c } };
          }
          if (!srv.treinamentos.has(p.id)) srv.treinamentos.set(p.id, { id: p.id, instrutor_id: ap.uid, payload: copia(p) });
          srv.rascunhos.delete(p.id); // gatilho do SQL 10
          return { data: { ok: true, id: p.id }, error: null };
        }
        if (nome === 'agenda_vincular') return { data: { ok: true }, error: null };
        return { data: null, error: { code: 'PGRST202', message: 'função desconhecida ' + nome } };
      }
    };
  };
  return srv;
}
