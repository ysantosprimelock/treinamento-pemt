// Fila de envio ao Supabase.
// Regras de segurança dos dados:
//  * O treinamento só vira "enviado" depois que o banco confirma o registro.
//  * Nada é apagado do aparelho em caso de falha.
//  * Arquivos já enviados não são reenviados (economiza dados em sinal fraco).
//  * O mesmo treinamento reenviado nunca duplica (id gerado no aparelho + função idempotente no banco).
import { BUCKET, DIAS_MANTER_ENVIADOS } from '../config.js';
import { listaEmails } from './util.js';
import { garantirProva, comProva, resultadoDoOperador } from '../prova/index.js';

const pad2 = n => String(n).padStart(2, '0');
const iso = ms => (ms ? new Date(ms).toISOString() : null);

// "Impressão digital" (SHA-256) de um arquivo: confere depois se o PDF é idêntico ao enviado
export async function sha256(blob) {
  const h = await globalThis.crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  return [...new Uint8Array(h)].map(b => b.toString(16).padStart(2, '0')).join('');
}
const MINUTO = 60 * 1000;

export function classificarErro(err) {
  const msg = String((err && err.message) || err || 'Erro desconhecido');
  const code = err && err.code;
  if (code === 'LOCAL') return { tipo: 'correcao', msg };
  if (code === 'P0001' || code === '42501' || code === '22P02' || code === '23514' || code === '23505') return { tipo: 'correcao', msg };
  if (code === '28000' || /jwt|token|sess(ion|ão)|not authenticated|401/i.test(msg)) {
    return { tipo: 'sessao', msg: 'Sessão expirada. Entre novamente para enviar.' };
  }
  if (/fetch|network|rede|timeout|aborted|abort|load failed|connection|conex/i.test(msg)) {
    return { tipo: 'rede', msg: 'Sem conexão com o servidor. O app tenta de novo sozinho.' };
  }
  return { tipo: 'outro', msg };
}

function erroLocal(msg) {
  const e = new Error(msg);
  e.code = 'LOCAL';
  return e;
}

// carregarLogo: função que devolve os bytes (Uint8Array) do PNG da logo, ou null
export function criarSync({ supabase, db, agora = () => Date.now(), carregarLogo = async () => null }) {
  let rodando = false;
  let instrutor = { uid: null, nome: '' };
  let logoCache;

  async function subir(arquivo, caminho, tipo) {
    if (arquivo.enviadoPath === caminho) return; // já está no servidor
    const { error } = await supabase.storage.from(BUCKET).upload(caminho, arquivo.blob, { upsert: true, contentType: tipo });
    if (error) throw error;
    arquivo.enviadoPath = caminho;
    await db.put('arquivos', arquivo);
  }

  async function enviarUm(t, uid) {
    t.status = 'enviando';
    t.tentativas = (t.tentativas || 0) + 1;
    t.ultimaTentativa = agora();
    await db.put('treinamentos', t);

    const arquivos = Object.fromEntries((await db.arquivosDe(t.id)).map(a => [a.chave, a]));
    const base = `${uid}/${t.id}/`;
    // Arquivo que já subiu para a pasta certa enquanto o treinamento estava em andamento (nuvem): reaproveita
    const destino = (a, pasta, padrao) => (a.enviadoPath && a.enviadoPath.startsWith(`${base}${pasta}/`) ? a.enviadoPath : padrao);

    // Já registrado (por este ou por outro aparelho, ex.: queda logo depois da confirmação):
    // não sobe nada de novo, só confere a ligação com o agendamento e marca como enviado.
    let jaNoServidor = null;
    try {
      const r = await supabase.from('treinamentos').select('id').eq('id', t.id).maybeSingle();
      jaNoServidor = r && !r.error ? r.data : null;
    } catch { /* sem resposta: segue o envio normal (registrar_treinamento também não duplica) */ }
    if (jaNoServidor) {
      await enviarEvidencias(t, base, arquivos, destino);
      await vincularAgenda(t);
      return marcarEnviado(t);
    }

    const fotos = [];
    for (let i = 0; i < t.fotos.length; i++) {
      const a = arquivos[t.fotos[i]];
      if (!a) throw erroLocal(`Foto ${i + 1} não encontrada no aparelho.`);
      const caminho = destino(a, 'fotos', `${base}fotos/${pad2(i + 1)}.jpg`);
      await subir(a, caminho, 'image/jpeg');
      fotos.push(caminho);
    }

    const participantes = [];
    for (let i = 0; i < t.operadores.length; i++) {
      const o = t.operadores[i];
      const a = arquivos[(t.assinaturas || {})[o.k]];
      if (!a) throw erroLocal(`Assinatura de ${o.nome || 'operador ' + (i + 1)} não encontrada no aparelho.`);
      const caminho = destino(a, 'assinaturas', `${base}assinaturas/${pad2(i + 1)}.png`);
      await subir(a, caminho, 'image/png');
      participantes.push({ nome: o.nome.trim(), cpf: o.cpf, funcao: (o.funcao || '').trim(), assinatura_path: caminho });
    }

    // Provas: comprovante em PDF de quem respondeu a prova (QR ou papel) + avaliação para o banco.
    // A decisão do instrutor (Aprovar/Reprovar) vale sobre a nota; o comprovante mostra as respostas
    // e a nota reais, com o resultado final, e não menciona a decisão. Quem não fez prova não tem comprovante.
    // Treinamentos finalizados em versões antigas do app não têm "provas": seguem como antes.
    // Sem prova (só prática): cada operador vai como decisão do instrutor (aprovado, ou reprovado na prática).
    const semProva = comProva(t) === false;
    const provas = semProva ? {} : (t.provas || {});
    const decisoes = semProva ? {} : (t.decisoes || {});
    const finais = t.operadores.map(o => resultadoDoOperador(t, o));
    if (semProva) {
      t.operadores.forEach((o, i) => {
        const d = (t.decisoesPratica || {})[o.k];
        participantes[i].avaliacao = { modo: 'instrutor', decisao_instrutor: finais[i] === true, em: new Date((d && d.em) || t.finalizadoEm || agora()).toISOString() };
      });
    }
    for (let i = 0; i < t.operadores.length; i++) {
      const o = t.operadores[i];
      const r = provas[o.k] && (provas[o.k].modo === 'qr' || provas[o.k].modo === 'papel') ? provas[o.k] : null;
      const d = decisoes[o.k] && typeof decisoes[o.k].aprovado === 'boolean' ? decisoes[o.k] : null;
      if (!r && !d) continue;
      const decisao = d ? d.aprovado : null;
      if (!r) {
        participantes[i].avaliacao = { modo: 'instrutor', decisao_instrutor: decisao, em: new Date(d.em || agora()).toISOString() };
        continue;
      }
      const chave = `${t.id}:comp:${o.k}`;
      let comp = await db.get('arquivos', chave);
      if (!comp) {
        if (logoCache === undefined) logoCache = await carregarLogo();
        const { gerarComprovante } = await import('./provaPdf.js');
        const bytesDe = async c => (c && arquivos[c] ? new Uint8Array(await arquivos[c].blob.arrayBuffer()) : null);
        const fotosDaFolha = async pr => {
          const chaves = Array.isArray(pr.folhas) ? pr.folhas : pr.folha ? [pr.folha] : [];
          const lista = [];
          for (const c of chaves) { const b = await bytesDe(c); if (b) lista.push(b); }
          return lista;
        };
        const bytes = await gerarComprovante({
          prova: await garantirProva(supabase, r.provaId), cliente: t.cliente.trim(), cidade: t.cidade.trim(), uf: t.uf, data: t.data,
          instrutor: instrutor.nome, fabricantes: t.fabricantes, maquinas: t.maquinas,
          operador: { nome: o.nome.trim(), cpf: o.cpf }, resultado: { ...r, aprovado: finais[i] === true }
        }, logoCache, await bytesDe(t.assinaturas[o.k]), r.modo === 'papel' ? await fotosDaFolha(r) : [], new Date(agora()));
        comp = { chave, treinamentoId: t.id, tipo: 'comprovante', blob: new Blob([bytes], { type: 'application/pdf' }) };
        await db.put('arquivos', comp);
      }
      const caminho = `${base}provas/${pad2(i + 1)}.pdf`;
      await subir(comp, caminho, 'application/pdf');
      const em = r.em ? new Date(r.em).toISOString() : null;
      participantes[i].avaliacao = r.modo === 'qr'
        ? { modo: 'qr', tentativa_id: r.tentativaId, em, comprovante_path: caminho, decisao_instrutor: decisao }
        : { modo: 'papel', prova_id: r.provaId, respostas: r.respostas, em, comprovante_path: caminho, decisao_instrutor: decisao };
    }

    // Lista de presença em PDF (gerada no aparelho com os mesmos dados enviados ao banco)
    const caminhoPdf = `${base}lista-presenca.pdf`;
    let pdf = await db.get('arquivos', `${t.id}:pdf`);
    if (!pdf) {
      if (logoCache === undefined) logoCache = await carregarLogo();
      const { gerarListaPresenca } = await import('./pdf.js');
      const bytesDe = async chave => new Uint8Array(await arquivos[chave].blob.arrayBuffer());
      const assinBytes = [];
      for (const o of t.operadores) assinBytes.push(await bytesDe(t.assinaturas[o.k]));
      const fotosBytes = [];
      for (const c of t.fotos) fotosBytes.push(await bytesDe(c));
      const bytes = await gerarListaPresenca({
        id: t.id, cliente: t.cliente.trim(), cidade: t.cidade.trim(), uf: t.uf, data: t.data,
        instrutor: instrutor.nome, fabricantes: t.fabricantes, maquinas: t.maquinas,
        operadores: t.operadores.map((o, i) => ({ nome: o.nome.trim(), cpf: o.cpf, aprovado: finais[i] === null ? undefined : finais[i] })),
        inicio: t.criadoEm, fim: t.finalizadoEm, fotosInfo: t.fotos.map(c => { const f = (t.fotosInfo || {})[c]; return f ? { em: f.em, local: f.local } : null; })
      }, assinBytes, fotosBytes, logoCache, new Date(agora()));
      pdf = { chave: `${t.id}:pdf`, treinamentoId: t.id, tipo: 'pdf', blob: new Blob([bytes], { type: 'application/pdf' }) };
      await db.put('arquivos', pdf);
    }
    await subir(pdf, caminhoPdf, 'application/pdf');

    const payload = {
      id: t.id,
      cliente: t.cliente.trim(),
      local: t.local.trim(),
      cidade: t.cidade.trim(),
      uf: t.uf,
      data: t.data,
      email_cliente: listaEmails(t.emailCliente).join(', '),
      criado_no_aparelho_em: new Date(t.criadoEm).toISOString(),
      fabricantes: t.fabricantes,
      maquinas: t.maquinas,
      fotos,
      participantes
    };
    const { data, error } = await supabase.rpc('registrar_treinamento', { p: payload });
    if (error) throw error;
    if (!data || data.ok !== true) throw new Error('Resposta inesperada do servidor.');

    await enviarEvidencias(t, base, arquivos, destino);
    await vincularAgenda(t);
    await marcarEnviado(t);
  }

  // Prova documental (SQL 11): abertura/finalização, hora e local das fotos e SHA-256 dos PDFs que ESTE
  // aparelho enviou. O banco grava uma única vez. Falha de rede/sessão: tenta de novo depois (nada duplica).
  // Banco sem o SQL 11 ou outra recusa: não impede o envio do treinamento.
  async function enviarEvidencias(t, base, arquivos, destino) {
    const info = t.fotosInfo || {};
    const fotos = t.fotos.map((c, i) => {
      const a = arquivos[c];
      if (!a) return null;
      const f = info[c] || {};
      return {
        // Sem localização: só a hora e se veio da galeria (o banco aceita 'galeria' ou 'indisponivel')
        path: destino(a, 'fotos', `${base}fotos/${pad2(i + 1)}.jpg`), em: iso(f.em),
        local: f.local === 'galeria' ? 'galeria' : 'indisponivel'
      };
    }).filter(Boolean);
    const pdf = await db.get('arquivos', `${t.id}:pdf`);
    const lista_sha256 = pdf && pdf.enviadoPath === `${base}lista-presenca.pdf` ? await sha256(pdf.blob) : null;
    const comprovantes = [];
    for (let i = 0; i < t.operadores.length; i++) {
      const comp = await db.get('arquivos', `${t.id}:comp:${t.operadores[i].k}`);
      const caminho = `${base}provas/${pad2(i + 1)}.pdf`;
      if (comp && comp.enviadoPath === caminho) comprovantes.push({ path: caminho, sha256: await sha256(comp.blob) });
    }
    const { error } = await supabase.rpc('registrar_evidencias', {
      p: { id: t.id, inicio_em: iso(t.criadoEm), fim_em: iso(t.finalizadoEm), lista_sha256, fotos, comprovantes }
    });
    if (error) {
      const c = classificarErro(error);
      if (c.tipo === 'rede' || c.tipo === 'sessao') throw error;
      console.warn('Evidências não registradas:', error.message || error);
    }
  }

  // Treinamento iniciado a partir de um agendamento: avisa o banco (o agendamento vira "realizado").
  // Falha de rede/sessão: tenta de novo depois (o registro não duplica). Qualquer outra recusa
  // (ex.: agendamento apagado, banco sem o SQL 09) não impede o envio do treinamento.
  async function vincularAgenda(t) {
    if (!t.agendamentoId) return;
    const { data: v, error: ev } = await supabase.rpc('agenda_vincular', { p: { treinamento_id: t.id, agendamento_id: t.agendamentoId } });
    if (ev) {
      const c = classificarErro(ev);
      if (c.tipo === 'rede' || c.tipo === 'sessao') throw ev;
      console.warn('Agendamento não ligado:', ev.message || ev);
    } else if (v && v.ok === false) {
      console.warn('Agendamento não ligado:', v.motivo);
    }
  }

  async function marcarEnviado(t) {
    t.status = 'enviado';
    t.enviadoEm = agora();
    t.erro = null;
    t.tipoErro = null;
    t.proximaTentativa = 0;
    await db.put('treinamentos', t);
  }

  // ignorarEspera: não respeita o intervalo entre tentativas (ex.: internet voltou)
  // incluirCorrecao: tenta também os que o servidor recusou (botão "Enviar agora")
  async function sincronizar({ ignorarEspera = false, incluirCorrecao = false } = {}) {
    if (rodando) return { enviados: 0, falhas: 0, msg: 'Envio já em andamento.' };
    rodando = true;
    try {
      const { data } = await supabase.auth.getSession();
      const sessao = data && data.session;
      if (!sessao) return { enviados: 0, falhas: 0, semSessao: true, msg: 'Entre novamente para enviar os pendentes.' };
      const uid = sessao.user.id;

      // Nome do instrutor para a lista de presença (o mesmo que o banco grava)
      if (instrutor.uid !== uid) {
        const { data: perfil, error: errPerfil } = await supabase.from('perfis').select('nome').eq('id', uid).maybeSingle();
        if (errPerfil) return { enviados: 0, falhas: 0, msg: classificarErro(errPerfil).msg };
        instrutor = { uid, nome: (perfil && perfil.nome) || sessao.user.email || '' };
      }

      const fila = (await db.todos('treinamentos'))
        .filter(t => t.userId === uid && ['pronto', 'enviando', 'erro'].includes(t.status))
        .filter(t => incluirCorrecao || t.tipoErro !== 'correcao')
        .filter(t => ignorarEspera || !t.proximaTentativa || t.proximaTentativa <= agora())
        .sort((a, b) => (a.finalizadoEm || 0) - (b.finalizadoEm || 0));

      let enviados = 0, falhas = 0, ultimaMsg = '';
      for (const t of fila) {
        try {
          await enviarUm(t, uid);
          enviados++;
        } catch (err) {
          falhas++;
          const c = classificarErro(err);
          t.status = 'erro';
          t.erro = c.msg;
          t.tipoErro = c.tipo;
          const espera = Math.min(30, 2 ** Math.max(0, Math.min((t.tentativas || 1) - 1, 5))) * MINUTO;
          t.proximaTentativa = c.tipo === 'correcao' ? 0 : agora() + espera;
          await db.put('treinamentos', t);
          ultimaMsg = c.msg;
          if (c.tipo === 'rede' || c.tipo === 'sessao') break; // sem conexão/sessão: não adianta tentar os próximos agora
        }
      }

      let msg = '';
      if (enviados) msg = `${enviados} treinamento(s) enviado(s).`;
      if (falhas) msg = (msg ? msg + ' ' : '') + ultimaMsg;
      return { enviados, falhas, msg };
    } finally {
      rodando = false;
    }
  }

  // Apaga do aparelho os treinamentos já confirmados pelo servidor há mais de N dias.
  async function limparEnviadosAntigos(dias = DIAS_MANTER_ENVIADOS) {
    const limite = agora() - dias * 24 * 60 * MINUTO;
    const velhos = (await db.todos('treinamentos')).filter(t => t.status === 'enviado' && t.enviadoEm && t.enviadoEm < limite);
    for (const t of velhos) await db.apagarTreinamento(t.id);
    return velhos.length;
  }

  return { sincronizar, limparEnviadosAntigos, enviarUm };
}
