// Treinamentos em andamento na nuvem: continuar em outro aparelho com o mesmo login.
// Desenho completo em docs/SINCRONIZACAO.md.
//
// Regras:
//  * O aparelho continua sendo a fonte principal (funciona sem internet). A nuvem é uma cópia.
//  * Cada gravação na nuvem leva a versão que o aparelho conhecia (versao_base). Se a nuvem
//    estiver em outra versão, o servidor recusa e o app pergunta qual versão manter. Nada é
//    sobrescrito em silêncio.
//  * Fotos e assinaturas sobem para a pasta definitiva do treinamento; o envio final reaproveita.
//  * A situação da nuvem fica na loja "nuvem" do IndexedDB, separada do treinamento.
import { BUCKET } from '../config.js';

const PASTA = { foto: 'fotos', assinatura: 'assinaturas', folha: 'folhas' };
const ATIVOS = ['rascunho', 'pronto', 'enviando', 'erro'];
const ESPERA_MS = 3000;

// "Android · Chrome", "iPhone · Safari", "Windows · Edge"…
export function nomeAparelho(ua = (typeof navigator !== 'undefined' && navigator.userAgent) || '') {
  const so = /Android/i.test(ua) ? 'Android' : /iPhone/i.test(ua) ? 'iPhone' : /iPad/i.test(ua) ? 'iPad'
    : /Windows/i.test(ua) ? 'Windows' : /Mac OS X|Macintosh/i.test(ua) ? 'Mac' : /Linux/i.test(ua) ? 'Linux' : 'Aparelho';
  const nav = /Edg\//.test(ua) ? 'Edge' : /SamsungBrowser/.test(ua) ? 'Samsung Internet' : /OPR\//.test(ua) ? 'Opera'
    : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : '';
  return nav ? `${so} · ${nav}` : so;
}

const ehRede = e => /fetch|network|rede|timeout|aborted|abort|load failed|connection|conex/i.test(String((e && e.message) || e || ''));

// Tira do treinamento o que é só do aparelho antes de mandar para a nuvem
function paraNuvem(t) {
  const { erro, tipoErro, proximaTentativa, tentativas, ultimaTentativa, enviadoEm, ...resto } = t; // eslint-disable-line no-unused-vars
  return resto;
}

export function criarNuvem({ supabase, db, agora = () => Date.now(), aparelho = nomeAparelho(), aoMudar = () => {}, online = () => (typeof navigator === 'undefined' ? true : navigator.onLine) }) {
  const ocupados = new Set();   // ids sendo enviados agora
  const pendentes = new Set();  // ids com alteração esperando o envio
  const timers = {};
  let rodando = false;
  let estados = {};

  // ---------- situação (para a interface) ----------
  async function emitir() {
    const metas = await db.todos('nuvem').catch(() => []);
    const novo = {};
    for (const m of metas) {
      if (m.excluir) continue;
      let fase = m.salvoEm ? 'nuvem' : 'local';
      if (m.erro) fase = 'pendente';
      if (pendentes.has(m.id)) fase = 'pendente';
      if (ocupados.has(m.id)) fase = 'sincronizando';
      if (m.conflito) fase = 'conflito';
      novo[m.id] = { fase, salvoEm: m.salvoEm || null, aparelho: m.aparelho || '', conflito: m.conflito || null, erro: m.erro || null };
    }
    for (const id of pendentes) if (!novo[id]) novo[id] = { fase: ocupados.has(id) ? 'sincronizando' : 'pendente', salvoEm: null, aparelho: '', conflito: null };
    estados = novo;
    aoMudar(estados);
  }
  const estado = id => estados[id] || null;

  const meta = async id => (await db.get('nuvem', id)) || null;
  const gravarMeta = async (id, mudancas) => {
    const atual = (await meta(id)) || { id, versao: 0 };
    const m = { ...atual, ...mudancas, id };
    await db.put('nuvem', m);
    return m;
  };

  async function uidAtual() {
    const { data } = await supabase.auth.getSession();
    return data && data.session ? data.session.user.id : null;
  }

  const sincronizaveis = async id => (await db.arquivosDe(id)).filter(a => PASTA[a.tipo]);

  // O treinamento tem algo que a nuvem ainda não tem?
  async function sujo(t, m) {
    if (!m || !m.versao) return true;
    if ((t.atualizadoEm || 0) !== (m.rev || 0)) return true;
    return (await sincronizaveis(t.id)).some(a => !a.enviadoPath);
  }

  // ---------- envio de um treinamento ----------
  // forcarBase: versão a usar como base (resolver conflito mantendo a versão deste aparelho)
  async function enviarUm(t, uid, { forcarBase } = {}) {
    if (!t || !ATIVOS.includes(t.status) || t.userId !== uid) return { ignorado: true };
    let m = await meta(t.id);
    if (m && m.excluir) return { ignorado: true };
    if (m && m.conflito && forcarBase === undefined) return { conflito: true };
    const base = `${uid}/${t.id}/`;

    // 1. Arquivos novos (ou refeitos) sobem para a pasta definitiva, com nome único por revisão
    const arquivos = await sincronizaveis(t.id);
    for (const a of arquivos) {
      if (a.enviadoPath && a.enviadoPath.startsWith(base)) continue;
      const png = (a.blob && a.blob.type === 'image/png') || a.tipo === 'assinatura';
      const nome = `${a.chave.slice(t.id.length + 1).replace(/[^A-Za-z0-9-]+/g, '-')}-${agora().toString(36)}`;
      const caminho = `${base}${PASTA[a.tipo]}/${nome}.${png ? 'png' : 'jpg'}`;
      const { error } = await supabase.storage.from(BUCKET).upload(caminho, a.blob, { upsert: true, contentType: png ? 'image/png' : 'image/jpeg' });
      if (error) throw error;
      // Só marca como enviado se o arquivo não mudou enquanto subia (ex.: assinatura refeita)
      const atual = await db.get('arquivos', a.chave);
      if (atual && atual.rev === a.rev) {
        atual.enviadoPath = caminho;
        await db.put('arquivos', atual);
        a.enviadoPath = caminho;
      }
    }

    // 2. Dados + lista de arquivos (manifesto) com controle de versão
    const manifesto = {};
    for (const a of arquivos) if (a.enviadoPath && a.enviadoPath.startsWith(base)) manifesto[a.chave] = { c: a.enviadoPath, t: a.tipo };
    const dados = { ...paraNuvem(t), __arquivos: manifesto };
    const versaoBase = forcarBase !== undefined ? forcarBase : (m ? m.versao || 0 : 0);
    const { data, error } = await supabase.rpc('rascunho_salvar', {
      p: { id: t.id, dados, versao_base: versaoBase, situacao: t.status === 'rascunho' ? 'rascunho' : 'finalizado', aparelho }
    });
    if (error) throw error;
    if (!data) throw new Error('Resposta vazia do servidor.');

    if (data.ja_enviado) {
      await gravarMeta(t.id, { conflito: null, erro: null, jaEnviado: true });
      return { jaEnviado: true };
    }
    if (data.conflito || data.removido) {
      await gravarMeta(t.id, {
        conflito: data.removido ? { removido: true } : { versao: data.versao, aparelho: data.aparelho || '', em: data.atualizado_em || null },
        erro: null
      });
      return { conflito: true };
    }
    if (data.ok !== true) throw new Error('Resposta inesperada do servidor.');

    const remotos = Object.values(manifesto).map(x => x.c);
    const antigos = ((m && m.remotos) || []).filter(c => !remotos.includes(c));
    m = await gravarMeta(t.id, {
      versao: data.versao, rev: t.atualizadoEm || 0, salvoEm: data.atualizado_em ? Date.parse(data.atualizado_em) : agora(),
      aparelho, remotos, conflito: null, erro: null
    });
    // Fotos removidas e assinaturas refeitas: apaga a versão antiga da nuvem (sem bloquear se falhar)
    if (antigos.length) await supabase.storage.from(BUCKET).remove(antigos).catch(() => {});
    return { ok: true, versao: m.versao };
  }

  // ---------- baixar da nuvem ----------
  async function baixar(id, uid) {
    const { data: r, error } = await supabase.from('rascunhos')
      .select('id, dados, versao, situacao, aparelho, atualizado_em').eq('id', id).maybeSingle();
    if (error) throw error;
    if (!r) return null;
    const { __arquivos: manifesto = {}, ...dados } = r.dados || {};
    const locais = Object.fromEntries((await db.arquivosDe(id)).map(a => [a.chave, a]));
    for (const [chave, { c, t: tipo }] of Object.entries(manifesto)) {
      if (locais[chave] && locais[chave].enviadoPath === c) continue;
      const { data: blob, error: e } = await supabase.storage.from(BUCKET).download(c);
      if (e) throw e;
      await db.put('arquivos', { chave, treinamentoId: id, tipo, blob, enviadoPath: c });
    }
    for (const a of Object.values(locais)) if (PASTA[a.tipo] && !manifesto[a.chave]) await db.del('arquivos', a.chave);
    // Finalizado em outro aparelho: entra na fila de envio deste
    const t = {
      ...dados, userId: uid, status: r.situacao === 'finalizado' ? 'pronto' : 'rascunho',
      erro: null, tipoErro: null, proximaTentativa: 0, tentativas: 0
    };
    if (r.situacao === 'finalizado') {
      // Lista de presença e comprovantes são gerados de novo neste aparelho, com os dados da nuvem
      await db.del('arquivos', `${id}:pdf`).catch(() => {});
      for (const a of Object.values(locais)) if (a.tipo === 'comprovante') await db.del('arquivos', a.chave).catch(() => {});
    }
    await db.put('treinamentos', t);
    await gravarMeta(id, {
      versao: r.versao, rev: t.atualizadoEm || 0, salvoEm: Date.parse(r.atualizado_em) || agora(),
      aparelho: r.aparelho || '', remotos: Object.values(manifesto).map(x => x.c), conflito: null, erro: null, excluir: false
    });
    return t;
  }

  // ---------- apagar da nuvem ----------
  async function excluirRemoto(id, uid) {
    const m = await meta(id);
    const caminhos = ((m && m.remotos) || []).filter(c => c.startsWith(`${uid}/${id}/`));
    if (caminhos.length) await supabase.storage.from(BUCKET).remove(caminhos).catch(() => {});
    const { error } = await supabase.rpc('rascunho_excluir', { p_id: id });
    if (error) throw error;
    await db.del('nuvem', id);
  }

  // ---------- ciclo completo ----------
  // emEdicao: id aberto no editor agora (não é substituído por baixo do instrutor)
  async function sincronizar({ emEdicao = null } = {}) {
    if (rodando || !online()) return { pulou: true };
    rodando = true;
    const res = { enviados: 0, baixados: 0, conflitos: 0, removidos: 0, erros: 0 };
    try {
      const uid = await uidAtual();
      if (!uid) return { ...res, semSessao: true };
      const metas = Object.fromEntries((await db.todos('nuvem')).map(m => [m.id, m]));
      const todos = await db.todos('treinamentos');
      const locais = Object.fromEntries(todos.map(t => [t.id, t]));

      // 1. Descartados neste aparelho sem internet
      for (const m of Object.values(metas)) {
        if (!m.excluir) continue;
        try { await excluirRemoto(m.id, uid); res.removidos++; } catch (e) { res.erros++; if (ehRede(e)) throw e; }
      }

      // 2. Envia o que mudou aqui
      for (const t of todos) {
        if (t.userId !== uid || !ATIVOS.includes(t.status)) continue;
        const m = metas[t.id];
        if (m && (m.conflito || m.excluir)) continue;
        if (!(await sujo(t, m))) continue;
        ocupados.add(t.id); emitir();
        try {
          const r = await enviarUm(t, uid);
          if (r.ok) { res.enviados++; pendentes.delete(t.id); }
          if (r.conflito) res.conflitos++;
        } catch (e) {
          res.erros++;
          await gravarMeta(t.id, { erro: ehRede(e) ? 'rede' : String(e.message || e) });
          if (ehRede(e)) throw e;
        } finally { ocupados.delete(t.id); }
      }

      // 3. Traz o que mudou em outros aparelhos
      const { data: remotos, error } = await supabase.from('rascunhos')
        .select('id, versao, situacao, aparelho, atualizado_em').eq('instrutor_id', uid);
      if (error) throw error;
      const naNuvem = new Set();
      for (const r of remotos || []) {
        naNuvem.add(r.id);
        const m = (await meta(r.id)) || null;
        const local = locais[r.id];
        if (m && (m.excluir || m.conflito)) continue;
        if (local && local.status === 'enviado') continue;
        if (m && m.versao >= r.versao) continue;
        if (local && (r.id === emEdicao || (m && m.versao && await sujo(local, m)) || !m)) {
          // Mudou nos dois lados (ou está aberto no editor): pergunta
          await gravarMeta(r.id, { conflito: { versao: r.versao, aparelho: r.aparelho || '', em: r.atualizado_em } });
          res.conflitos++;
          continue;
        }
        ocupados.add(r.id); emitir();
        try { if (await baixar(r.id, uid)) res.baixados++; } finally { ocupados.delete(r.id); }
      }

      // 4. Sumiu da nuvem: foi enviado (por qualquer aparelho) ou descartado em outro aparelho
      for (const t of todos) {
        const m = metas[t.id];
        if (t.userId !== uid || t.status !== 'rascunho' || !m || !m.versao || naNuvem.has(t.id) || m.conflito) continue;
        const { data: reg } = await supabase.from('treinamentos').select('id').eq('id', t.id).maybeSingle();
        if (reg) {
          await db.put('treinamentos', { ...t, status: 'enviado', enviadoEm: agora(), erro: null, tipoErro: null });
        } else {
          await gravarMeta(t.id, { conflito: { removido: true } });
          res.conflitos++;
        }
      }
      return res;
    } catch (e) {
      return { ...res, erro: ehRede(e) ? 'rede' : String((e && e.message) || e) };
    } finally {
      rodando = false;
      await emitir();
    }
  }

  // ---------- alteração no editor: envia alguns segundos depois ----------
  async function enviarAgora(id) {
    clearTimeout(timers[id]);
    if (!online()) return;
    if (ocupados.has(id) || rodando) { agendar(id); return; }
    const uid = await uidAtual();
    if (!uid) return;
    const t = await db.get('treinamentos', id);
    if (!t) { pendentes.delete(id); emitir(); return; }
    if (!(await sujo(t, await meta(id)))) { pendentes.delete(id); emitir(); return; } // nada novo
    ocupados.add(id); emitir();
    try {
      const r = await enviarUm(t, uid);
      // Mudou de novo enquanto subia? agenda mais uma rodada
      const depois = await db.get('treinamentos', id);
      if (r.ok && depois && (await sujo(depois, await meta(id)))) agendar(id);
      else pendentes.delete(id);
    } catch (e) {
      await gravarMeta(id, { erro: ehRede(e) ? 'rede' : String(e.message || e) });
    } finally {
      ocupados.delete(id);
      emitir();
    }
  }

  function agendar(id) {
    pendentes.add(id);
    clearTimeout(timers[id]);
    timers[id] = setTimeout(() => { enviarAgora(id); }, ESPERA_MS);
    emitir();
  }

  // ---------- conflito ----------
  // escolha: 'aparelho' (mantém a versão deste aparelho) | 'nuvem' (usa a da nuvem)
  async function resolver(id, escolha) {
    const uid = await uidAtual();
    if (!uid) throw new Error('Entre novamente para resolver.');
    const m = await meta(id);
    if (!m || !m.conflito) return;
    if (escolha === 'nuvem') {
      if (m.conflito.removido) await db.apagarTreinamento(id); // descartado lá: descarta aqui também
      else await baixar(id, uid);
    } else {
      const t = await db.get('treinamentos', id);
      const base = m.conflito.removido ? 0 : m.conflito.versao;
      await gravarMeta(id, { conflito: null });
      const r = await enviarUm(t, uid, { forcarBase: base });
      if (!r.ok && !r.jaEnviado) throw new Error('A nuvem mudou de novo. Tente outra vez.');
    }
    await emitir();
  }

  // ---------- descartar ----------
  // Chamar depois de apagar o treinamento do aparelho. Sem internet, fica marcado e é feito depois.
  async function excluir(id, remotosAntes = []) {
    pendentes.delete(id);
    clearTimeout(timers[id]);
    await db.put('nuvem', { id, excluir: true, remotos: remotosAntes });
    try {
      const uid = await uidAtual();
      if (uid && online()) await excluirRemoto(id, uid);
    } catch { /* fica marcado; o próximo ciclo tenta de novo */ }
    await emitir();
  }

  // Apaga do aparelho e da nuvem (o treinamento em andamento foi descartado pelo instrutor)
  async function descartar(id) {
    const m = await meta(id);
    await db.apagarTreinamento(id);
    await excluir(id, (m && m.remotos) || []);
  }

  return { sincronizar, agendar, enviarAgora, resolver, descartar, estado, emitir, meta, _enviarUm: enviarUm, _baixar: baixar };
}
