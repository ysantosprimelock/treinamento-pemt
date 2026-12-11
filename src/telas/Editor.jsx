import { useCallback, useEffect, useRef, useState } from 'react';
import * as db from '../lib/db';
import { MIN_FOTOS, MAX_FOTOS } from '../config';
import { UFS, uuid, nk, comUnico, palavras, fmtData, listaEmails, hoje } from '../lib/util';
import { mascaraCpf, cpfValido } from '../lib/cpf';
import { comprimir } from '../lib/imagem';
import PadAssinatura from '../componentes/PadAssinatura';
import Cabecalho from '../componentes/Cabecalho';
import EtapaProva, { textoResultado } from '../componentes/EtapaProva';
import StatusNuvem from '../componentes/StatusNuvem';
import AvisoConflito from '../componentes/AvisoConflito';
import Icone from '../componentes/Icone';
import { resultadoFinal, comProva, resultadoDoOperador } from '../prova/correcao.js';
import { aplicarResultadosQr, assinaturasPendentes, base64ParaBlob } from '../lib/provaApi';

// Campos que sempre ficam em MAIÚSCULAS
const up = s => String(s || '').toLocaleUpperCase('pt-BR');
const CAMPOS_MAIUSC = ['cliente', 'local', 'cidade'];
export const emailValido = v => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v);

// Ordem do fluxo: operadores (CPF) antes de tudo, porque a prova é ligada ao CPF.
// Depois, "Haverá prova?": com prova segue para a Prova; sem prova (só prática) vai direto às Fotos.
// Fotos depois da prova: são da parte prática. Quem fez a prova pelo QR code assina no próprio
// celular ao terminar; os demais assinam na última etapa, no aparelho do instrutor.
export const ETAPAS = { turma: 'Turma', operadores: 'Operadores', avaliacao: 'Avaliação', prova: 'Prova', fotos: 'Fotos', assinaturas: 'Assinaturas' };
export const passosDe = t => ['turma', 'operadores', 'avaliacao', ...(comProva(t) === false ? [] : ['prova']), 'fotos', 'assinaturas'];
const ANTIGOS = ['turma', 'operadores', 'prova', 'fotos', 'assinaturas']; // validar(número), como nas versões anteriores
const INTERVALO_ASSIN = 10000;

// Roteiro de fotos da prática (padrão documental)
export const ROTEIRO_FOTOS = [
  ['Turma com a máquina', 'todos de frente, a máquina inteira aparecendo'],
  ['Inspeção pré-uso', 'operador conferindo a máquina (pneus, comandos, plaquetas)'],
  ['EPI e cinto', 'operador no cesto com o cinto preso no ponto de ancoragem'],
  ['Operação em altura', 'plataforma elevada, área isolada e alguém no solo'],
  ['Comandos de solo', 'demonstração da descida de emergência']
];
const FAB_PADRAO = ['Skyjack', 'Genie', 'JLG'];

export function validar(passo, t) {
  const e = [];
  const id = typeof passo === 'number' ? ANTIGOS[passo] : passo;
  if (id === 'turma') {
    if (!t.cliente.trim()) e.push('Informe o cliente.');
    if (!t.local.trim()) e.push('Informe o local do treinamento.');
    if (!t.cidade.trim()) e.push('Informe a cidade.');
    if (!t.uf) e.push('Selecione a UF.');
    if (!t.data) e.push('Informe a data.');
    const emails = listaEmails(t.emailCliente);
    const ruins = emails.filter(x => !emailValido(x));
    if (ruins.length) e.push(`E-mail do cliente inválido: ${ruins.join(', ')}. Confira ou apague.`);
    if (emails.length > 10) e.push('Informe no máximo 10 e-mails do cliente.');
    if (!t.fabricantes.length) e.push('Marque ao menos um fabricante.');
    if (!t.maquinas.length) e.push('Adicione ao menos uma máquina ou modelo.');
  }
  if (id === 'fotos') {
    if (t.fotos.length < MIN_FOTOS || t.fotos.length > MAX_FOTOS) e.push(`Adicione de ${MIN_FOTOS} a ${MAX_FOTOS} fotos (agora: ${t.fotos.length}).`);
  }
  if (id === 'operadores') {
    const vistos = {};
    if (!t.operadores.length) e.push('Adicione ao menos um operador.');
    t.operadores.forEach((o, i) => {
      const r = `Operador ${i + 1}: `;
      if (!o.nome.trim() && !o.cpf.trim() && t.operadores.length > 1) { e.push(r + 'está vazio. Preencha ou remova.'); return; }
      if (palavras(o.nome).length < 2) e.push(r + 'informe o nome completo.');
      if (!cpfValido(o.cpf)) e.push(r + 'CPF inválido.');
      else {
        const so = o.cpf.replace(/\D/g, '');
        if (vistos[so]) e.push(r + 'CPF repetido.');
        vistos[so] = true;
      }
    });
  }
  if (id === 'avaliacao' && comProva(t) === undefined) e.push('Responda se haverá prova neste treinamento.');
  if (id === 'prova' && comProva(t) !== false) {
    const provas = t.provas || {}, decisoes = t.decisoes || {};
    const sem = t.operadores.filter(o => resultadoFinal(provas[o.k], decisoes[o.k]) === null);
    if (sem.length) e.push(`Falta o resultado da prova de ${sem.length} operador(es): ${sem.map(o => o.nome || 'sem nome').join(', ')}. Aplique a prova (QR code ou papel) ou toque em Aprovar/Reprovar.`);
  }
  if (id === 'assinaturas') {
    const faltam = t.operadores.filter(o => !(t.assinaturas || {})[o.k]);
    if (faltam.length) e.push(`Faltam ${faltam.length} assinatura(s): ${faltam.map(o => o.nome).join(', ')}.`);
  }
  return e;
}

const novoOp = () => ({ k: uuid(), nome: '', cpf: '', funcao: '' });

// Registro de cada foto: só a hora e a origem (câmera ou galeria). A localização (GPS) não é coletada.
const hm = ms => new Date(ms).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
export function legendaFoto(info) {
  if (!info) return '';
  const quando = info.em ? hm(info.em) : '';
  return info.local === 'galeria' ? `${quando} · da galeria` : `${quando} · câmera`;
}

export default function Editor({ id, listas, aoVoltar, aoFinalizar, api = null, online = false, carregarLogo = null, lerFoto = null, obterMapa = null,
  estadoNuvem = null, aoSalvo = () => {}, aoResolver = null, descartarTreinamento = db.apagarTreinamento }) {
  const [t, setT] = useState(null);
  const [passo, setPasso] = useState('turma');
  const [erros, setErros] = useState([]);
  const [urls, setUrls] = useState({});
  const [assinando, setAssinando] = useState(null);
  const [processando, setProcessando] = useState('');
  const [novoFab, setNovoFab] = useState('');
  const [novaMaq, setNovaMaq] = useState('');
  const tRef = useRef(null);
  // Enquanto o treinamento é substituído pela versão da nuvem (ou descartado), o editor não grava mais nada
  const bloqueado = useRef(false);
  const aoSalvoRef = useRef(aoSalvo);
  aoSalvoRef.current = aoSalvo;
  const urlsRef = useRef({});
  const camRef = useRef(null);
  const galRef = useRef(null);

  // Carrega do aparelho
  useEffect(() => {
    let vivo = true;
    (async () => {
      const reg = await db.get('treinamentos', id);
      if (!vivo) return;
      if (!reg) { aoVoltar(); return; }
      const arqs = await db.arquivosDe(id);
      const u = {};
      for (const a of arqs) u[a.chave] = URL.createObjectURL(a.blob);
      urlsRef.current = u;
      setUrls(u);
      tRef.current = reg;
      setT(reg);
    })();
    return () => { vivo = false; Object.values(urlsRef.current).forEach(URL.revokeObjectURL); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  // Salva no aparelho logo após cada alteração (a primeira vez é só a leitura do aparelho: não grava)
  const recemCarregado = useRef(true);
  useEffect(() => {
    if (!t) return;
    tRef.current = t;
    if (recemCarregado.current) { recemCarregado.current = false; return; }
    const h = setTimeout(() => {
      if (bloqueado.current) return;
      db.put('treinamentos', t).then(() => aoSalvoRef.current(), err => console.error(err));
    }, 300);
    return () => clearTimeout(h);
  }, [t]);

  const salvarAgora = useCallback(() => (tRef.current && !bloqueado.current ? db.put('treinamentos', tRef.current).catch(err => console.error(err)) : Promise.resolve()), []);

  // Conflito com outro aparelho: "nuvem" troca a versão local (o editor é recarregado); "aparelho" mantém esta
  async function resolverConflito(escolha) {
    if (escolha === 'nuvem') bloqueado.current = true;
    else await salvarAgora();
    try { await aoResolver(escolha); } catch (e) { bloqueado.current = false; throw e; }
  }

  // Salva imediatamente se o app for para segundo plano ou fechado
  useEffect(() => {
    const vis = () => { if (document.visibilityState === 'hidden') salvarAgora(); };
    document.addEventListener('visibilitychange', vis);
    window.addEventListener('pagehide', salvarAgora);
    return () => {
      document.removeEventListener('visibilitychange', vis);
      window.removeEventListener('pagehide', salvarAgora);
      salvarAgora();
    };
  }, [salvarAgora]);

  // ---------- Resultados e assinaturas do QR code ----------
  // Busca no servidor as provas feitas pelo celular e as assinaturas feitas no fim da prova.
  const sincronizar = useCallback(async () => {
    if (!api || !tRef.current) return;
    const lista = await api.resultados(tRef.current.id);
    const novas = aplicarResultadosQr(tRef.current, lista);
    if (novas) {
      tRef.current = { ...tRef.current, provas: novas };
      setT(prev => ({ ...prev, provas: novas, atualizadoEm: Date.now() }));
    }
    if (!api.assinatura) return;
    for (const p of assinaturasPendentes(tRef.current, lista)) {
      const r = await api.assinatura(tRef.current.id, p.cpf);
      if (!r || !r.png) continue;
      const blob = base64ParaBlob(r.png);
      const chave = `${id}:ass:${p.k}`;
      await db.put('arquivos', { chave, treinamentoId: id, tipo: 'assinatura', blob });
      setUrls(u => { if (u[chave]) URL.revokeObjectURL(u[chave]); const n = { ...u, [chave]: URL.createObjectURL(blob) }; urlsRef.current = n; return n; });
      const em = r.em || p.em;
      tRef.current = { ...tRef.current, assinaturas: { ...(tRef.current.assinaturas || {}), [p.k]: chave }, assinaturasQr: { ...(tRef.current.assinaturasQr || {}), [p.k]: em } };
      setT(prev => ({ ...prev, assinaturas: { ...(prev.assinaturas || {}), [p.k]: chave }, assinaturasQr: { ...(prev.assinaturasQr || {}), [p.k]: em }, atualizadoEm: Date.now() }));
    }
  }, [api, id]);

  // Na etapa Assinaturas, continua buscando as assinaturas feitas no celular
  const temSessao = !!(t && t.provaSessao);
  useEffect(() => {
    if (passo !== 'assinaturas' || !temSessao || !online || !api) return;
    const vai = () => sincronizar().catch(() => {});
    vai();
    const iv = setInterval(vai, INTERVALO_ASSIN);
    return () => clearInterval(iv);
  }, [passo, temSessao, online, api, sincronizar]);

  const alterar = fn => setT(prev => ({ ...prev, ...fn(prev), atualizadoEm: Date.now() }));
  const setCampo = k => e => { const v = CAMPOS_MAIUSC.includes(k) ? up(e.target.value) : e.target.value; alterar(() => ({ [k]: v })); };
  const addUrl = (chave, blob) => setUrls(u => { const n = { ...u, [chave]: URL.createObjectURL(blob) }; urlsRef.current = n; return n; });
  const tirarUrl = chave => setUrls(u => { if (u[chave]) URL.revokeObjectURL(u[chave]); const n = { ...u }; delete n[chave]; urlsRef.current = n; return n; });

  if (!t) return <div className="centro">Carregando…</div>;

  const baseFab = listas.fabricantes && listas.fabricantes.length ? listas.fabricantes : FAB_PADRAO;
  let todosFab = [];
  [...baseFab, ...t.fabricantes].forEach(f => { todosFab = comUnico(todosFab, f); });

  // ---------- Fotos ----------
  async function adicionarFotos(lista, origem = 'camera') {
    const arquivos = [...lista];
    for (const f of arquivos) {
      if (tRef.current.fotos.length >= MAX_FOTOS) { setErros([`O limite é de ${MAX_FOTOS} fotos.`]); break; }
      setProcessando('Processando foto…');
      try {
        const blob = await comprimir(f);
        const chave = `${id}:foto:${uuid()}`;
        await db.put('arquivos', { chave, treinamentoId: id, tipo: 'foto', blob });
        addUrl(chave, blob);
        // Só a hora e a origem da foto (sem localização)
        const info = { em: origem === 'camera' ? Date.now() : (f.lastModified || Date.now()), local: origem === 'camera' ? 'camera' : 'galeria' };
        tRef.current = { ...tRef.current, fotos: [...tRef.current.fotos, chave], fotosInfo: { ...(tRef.current.fotosInfo || {}), [chave]: info } };
        alterar(prev => ({ fotos: prev.fotos.includes(chave) ? prev.fotos : [...prev.fotos, chave], fotosInfo: { ...(prev.fotosInfo || {}), [chave]: info } }));
      } catch (err) {
        console.error(err);
        setErros(['Não foi possível salvar a foto. Tente de novo.']);
      }
    }
    setProcessando('');
  }
  async function removerFoto(chave) {
    alterar(prev => { const fi = { ...(prev.fotosInfo || {}) }; delete fi[chave]; return { fotos: prev.fotos.filter(c => c !== chave), fotosInfo: fi }; });
    tirarUrl(chave);
    await db.del('arquivos', chave);
  }

  // ---------- Assinaturas ----------
  async function salvarAssinatura(blob) {
    const k = assinando;
    const chave = `${id}:ass:${k}`;
    try {
      await db.put('arquivos', { chave, treinamentoId: id, tipo: 'assinatura', blob });
      tirarUrl(chave);
      addUrl(chave, blob);
      alterar(prev => {
        const qr = { ...(prev.assinaturasQr || {}) };
        delete qr[k]; // colhida neste aparelho: vale sobre a do celular
        return { assinaturas: { ...(prev.assinaturas || {}), [k]: chave }, assinaturasQr: qr };
      });
      setAssinando(null);
    } catch (err) {
      console.error(err);
      alert('Não foi possível salvar a assinatura no aparelho. Tente de novo.');
    }
  }

  // ---------- Operadores ----------
  function mudarOp(k, campo, valor) {
    const v = campo === 'cpf' ? mascaraCpf(valor) : campo === 'nome' ? up(valor) : valor;
    alterar(prev => {
      const res = { operadores: prev.operadores.map(o => (o.k === k ? { ...o, [campo]: v } : o)) };
      // resultado pelo QR code é ligado ao CPF: se o CPF mudar, o resultado deixa de valer
      const r = (prev.provas || {})[k];
      const antes = prev.operadores.find(o => o.k === k);
      const mudouCpf = campo === 'cpf' && antes && antes.cpf.replace(/\D/g, '') !== v.replace(/\D/g, '');
      if (mudouCpf && r && r.modo === 'qr') {
        const p = { ...prev.provas }; delete p[k]; res.provas = p;
      }
      // assinatura feita no celular também é ligada ao CPF
      if (mudouCpf && (prev.assinaturasQr || {})[k]) {
        const a = { ...(prev.assinaturas || {}) }; delete a[k];
        const q = { ...prev.assinaturasQr }; delete q[k];
        res.assinaturas = a; res.assinaturasQr = q;
      }
      return res;
    });
  }
  async function removerOp(o) {
    if ((o.nome || o.cpf) && !confirm('Remover este operador?')) return;
    const chave = (t.assinaturas || {})[o.k];
    alterar(prev => {
      const a = { ...(prev.assinaturas || {}) };
      delete a[o.k];
      const p = { ...(prev.provas || {}) };
      delete p[o.k];
      const d = { ...(prev.decisoes || {}) };
      delete d[o.k];
      const q = { ...(prev.assinaturasQr || {}) };
      delete q[o.k];
      return { operadores: prev.operadores.filter(x => x.k !== o.k), assinaturas: a, assinaturasQr: q, provas: p, decisoes: d };
    });
    if (chave) { tirarUrl(chave); await db.del('arquivos', chave); }
    for (const a of await db.arquivosDe(id).catch(() => [])) if (a.chave.startsWith(`${id}:folha:${o.k}`)) await db.del('arquivos', a.chave).catch(() => {});
  }

  // ---------- Navegação ----------
  function irPara(p) { setErros([]); setPasso(p); window.scrollTo({ top: 0 }); }
  function avancar() {
    const e = validar(passo, t);
    setErros(e);
    if (e.length) { window.scrollTo({ top: 0 }); return; }
    if (iPasso < lista.length - 1) { irPara(lista[iPasso + 1]); return; }
    finalizar();
  }

  // "Haverá prova?": Sim segue para a Prova; Não vai direto para as Fotos da prática
  function escolherProva(sim) {
    const temResultado = Object.keys(t.provas || {}).length > 0 || Object.keys(t.decisoes || {}).length > 0;
    if (!sim && comProva(t) !== false && temResultado
      && !confirm('Já há resultados de prova neste treinamento. Sem prova, eles não serão considerados (ficam guardados se você voltar para "Sim"). Continuar?')) return;
    const novo = { ...t, comProva: sim };
    alterar(() => ({ comProva: sim }));
    irPara(sim ? 'prova' : passosDe(novo)[passosDe(novo).indexOf('avaliacao') + 1]);
  }
  // Sem prova: o instrutor pode reprovar alguém na prática (toque de novo desfaz)
  function alternarPratica(o) {
    alterar(prev => {
      const d = { ...(prev.decisoesPratica || {}) };
      if (d[o.k] && d[o.k].aprovado === false) delete d[o.k];
      else d[o.k] = { aprovado: false, em: Date.now() };
      return { decisoesPratica: d };
    });
  }

  async function finalizar() {
    const todos = passosDe(t).flatMap(p => validar(p, t));
    if (todos.length) { setErros(todos); window.scrollTo({ top: 0 }); return; }
    const base = { ...tRef.current, ...t };
    const final = { ...base, cliente: up(base.cliente), local: up(base.local), cidade: up(base.cidade), emailCliente: listaEmails(base.emailCliente).join(', '),
      maquinas: base.maquinas.map(up), operadores: base.operadores.map(o => ({ ...o, nome: up(o.nome) })), status: 'pronto', finalizadoEm: Date.now(), atualizadoEm: Date.now(), erro: null, tipoErro: null, proximaTentativa: 0 };
    try {
      await db.put('treinamentos', final);
      tRef.current = final;
      aoFinalizar();
    } catch (err) {
      console.error(err);
      setErros(['Não foi possível salvar no aparelho. Verifique o espaço livre e tente de novo.']);
    }
  }
  async function descartar() {
    if (!confirm('Descartar este treinamento? Ele será apagado deste aparelho e da nuvem, com as fotos e assinaturas.')) return;
    bloqueado.current = true;
    tRef.current = null;
    await descartarTreinamento(id);
    aoVoltar();
  }

  const nAssin = t.operadores.filter(o => (t.assinaturas || {})[o.k]).length;
  const lista = passosDe(t);
  // A etapa atual saiu do caminho (ex.: escolheu "sem prova" estando na Prova): volta para a Avaliação
  const iPasso = lista.indexOf(passo) >= 0 ? lista.indexOf(passo) : lista.indexOf('avaliacao');
  const atual = lista[iPasso];
  const semProva = comProva(t) === false;
  const nAprovados = t.operadores.filter(o => resultadoDoOperador(t, o) === true).length;

  return (
    <>
      <Cabecalho
        titulo={t.cliente.trim() || 'Novo treinamento'}
        sub={<StatusNuvem estado={estadoNuvem} online={online} compacto />}
        direita={<button type="button" className="cab-acao" onClick={async () => { await salvarAgora(); aoVoltar(); }}><Icone nome="inicio" /><span>Início</span></button>}
      >
        <ol className={`passos${lista.length > 5 ? ' seis' : ''}`} aria-label="Etapas">
          {lista.map((p, i) => (
            <li key={p} className={i === iPasso ? 'on' : i < iPasso ? 'feito' : ''} aria-current={i === iPasso ? 'step' : undefined}>
              <span className="passo-num">{i < iPasso ? <><Icone nome="ok" tamanho="14" /><span className="sr">{i + 1}</span></> : i + 1}</span>
              {' '}<span className="passo-nome">{ETAPAS[p]}</span>
            </li>
          ))}
        </ol>
      </Cabecalho>

      <main>
        {estadoNuvem && estadoNuvem.fase === 'conflito' && aoResolver && (
          <AvisoConflito conflito={estadoNuvem.conflito} aoResolver={resolverConflito} />
        )}
        {erros.length > 0 && (
          <div className="aviso" role="alert">
            <b><Icone nome="alerta" tamanho="1.1em" /> Corrija antes de continuar</b>
            <ul>{erros.map(e => <li key={e}>{e}</li>)}</ul>
          </div>
        )}

        {atual === 'turma' && (
          <>
            {t.agendamentoId && (
              <div className="aviso atencao" role="note">
                <b><Icone nome="agenda" tamanho="1.1em" /> Agendado pela Kimtech</b>
                <p>{t.agendamento && t.agendamento.data ? fmtData(t.agendamento.data) : ''}{t.agendamento && t.agendamento.horario ? ` às ${t.agendamento.horario}` : ''}. Os dados abaixo vieram do agendamento: confira e corrija o que mudou em campo.</p>
                {t.agendamento && t.agendamento.observacoes && <p><b>Observação:</b> {t.agendamento.observacoes}</p>}
                {t.data && t.data !== hoje() && <p className="erro-campo" style={{ marginTop: 6 }}>A data do treinamento ({fmtData(t.data)}) não é a de hoje. Se o treinamento é hoje, corrija a data.</p>}
              </div>
            )}
            <section className="sec">
              <h2>Dados da turma</h2>
              <label>Cliente (empresa)<input className="maiusc" list="dl-clientes" autoComplete="off" autoCapitalize="characters" value={t.cliente} onChange={setCampo('cliente')} /></label>
              <datalist id="dl-clientes">{(listas.clientes || []).map(c => <option key={c} value={c} />)}</datalist>
              <label>Local do treinamento<input className="maiusc" autoComplete="off" autoCapitalize="characters" placeholder="Unidade, pátio, obra…" value={t.local} onChange={setCampo('local')} /></label>
              <div className="dois">
                <label>Cidade<input className="maiusc" autoComplete="off" autoCapitalize="characters" value={t.cidade} onChange={setCampo('cidade')} /></label>
                <label>UF
                  <select value={t.uf} onChange={setCampo('uf')}>
                    <option value="">—</option>
                    {UFS.map(u => <option key={u} value={u}>{u}</option>)}
                  </select>
                </label>
              </div>
              <label>Data<input type="date" value={t.data} onChange={setCampo('data')} /></label>
              <label>E-mails do cliente (envio dos certificados)
                <input type="text" inputMode="email" autoComplete="off" autoCapitalize="off" spellCheck={false} placeholder="compras@cliente.com.br, sst@cliente.com.br"
                  value={t.emailCliente || ''} onChange={e => { const v = e.target.value.toLowerCase(); alterar(() => ({ emailCliente: v })); }} />
              </label>
              {(() => {
                const ruins = listaEmails(t.emailCliente).filter(x => !emailValido(x));
                return ruins.length ? <span className="erro-campo">E-mail incompleto ou inválido: {ruins.join(', ')}</span> : null;
              })()}
              <p className="dica" style={{ marginTop: 4 }}>Para mais de um, separe por vírgula. Opcional: sem e-mail, os certificados vão só para a Kimtech.</p>
            </section>

            <section className="sec">
              <h2>Fabricantes</h2>
              <p className="dica">Marque todos os fabricantes das máquinas deste treinamento.</p>
              <div className="chips">
                {todosFab.map(f => {
                  const on = t.fabricantes.some(x => nk(x) === nk(f));
                  return (
                    <button key={f} type="button" className="chip" aria-pressed={on}
                      onClick={() => alterar(prev => ({ fabricantes: on ? prev.fabricantes.filter(x => nk(x) !== nk(f)) : [...prev.fabricantes, f] }))}>
                      {f}
                    </button>
                  );
                })}
              </div>
              <div className="add">
                <input placeholder="Outro fabricante" autoComplete="off" value={novoFab} onChange={e => setNovoFab(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); alterar(prev => ({ fabricantes: comUnico(prev.fabricantes, novoFab, baseFab) })); setNovoFab(''); } }} />
                <button type="button" className="btn" onClick={() => { alterar(prev => ({ fabricantes: comUnico(prev.fabricantes, novoFab, baseFab) })); setNovoFab(''); }}>Adicionar</button>
              </div>
            </section>

            <section className="sec">
              <h2>Máquinas e modelos</h2>
              {(() => {
                // Modelos cadastrados no painel para os fabricantes marcados (funciona sem internet)
                const grupos = t.fabricantes.map(f => {
                  const chave = Object.keys(listas.porFabricante || {}).find(x => nk(x) === nk(f));
                  return [f, chave ? listas.porFabricante[chave] : []];
                }).filter(([, ms]) => ms.length);
                if (!grupos.length) return <p className="dica">Digite o modelo e toque em Adicionar.</p>;
                return (
                  <>
                    <p className="dica">Toque nos modelos usados. Se não estiver na lista, digite abaixo.</p>
                    {grupos.map(([f, ms]) => (
                      <div key={f} className="grupo-modelos">
                        <small className="grupo-titulo">{f}</small>
                        <div className="chips">
                          {ms.map(m => {
                            const on = t.maquinas.some(x => nk(x) === nk(m));
                            return (
                              <button key={m} type="button" className="chip" aria-pressed={on}
                                onClick={() => alterar(prev => ({ maquinas: on ? prev.maquinas.filter(x => nk(x) !== nk(m)) : comUnico(prev.maquinas, up(m)) }))}>
                                {m}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                  </>
                );
              })()}
              <div className="add">
                <input className="maiusc" list="dl-maquinas" placeholder="Outro modelo (ex.: 3219, GS-1930)" aria-label="Outro modelo" autoComplete="off" autoCapitalize="characters" value={novaMaq} onChange={e => setNovaMaq(up(e.target.value))}
                  onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); alterar(prev => ({ maquinas: comUnico(prev.maquinas, up(novaMaq), (listas.maquinas || []).map(up)) })); setNovaMaq(''); } }} />
                <button type="button" className="btn" onClick={() => { alterar(prev => ({ maquinas: comUnico(prev.maquinas, up(novaMaq), (listas.maquinas || []).map(up)) })); setNovaMaq(''); }}>Adicionar</button>
              </div>
              <datalist id="dl-maquinas">{(listas.maquinas || []).map(m => <option key={m} value={m} />)}</datalist>
              <ul className="tags">
                {t.maquinas.map(m => (
                  <li key={m}><span>{m}</span>
                    <button type="button" aria-label={`Remover ${m}`} onClick={() => alterar(prev => ({ maquinas: prev.maquinas.filter(x => x !== m) }))}>×</button>
                  </li>
                ))}
              </ul>
            </section>
          </>
        )}

        {atual === 'fotos' && (
          <section className="sec">
            <h2>Fotos da prática</h2>
            <p className="dica">De {MIN_FOTOS} a {MAX_FOTOS} fotos, tiradas durante o treinamento prático. Servem como registro documental: siga o roteiro abaixo.</p>
            <ol className="roteiro">
              {ROTEIRO_FOTOS.map(([tit, desc]) => <li key={tit}><b>{tit}</b> <span>{desc}</span></li>)}
            </ol>
            <p className="dica">Celular na <b>horizontal</b>, luz atrás de quem fotografa, sem zoom. Rostos visíveis; não fotografe documentos nem CPF.</p>
            <p className="dica">O app registra a <b>hora</b> de cada foto, como prova do treinamento. A localização não é registrada.</p>
            <div className="dois">
              <button type="button" className="btn prim" disabled={t.fotos.length >= MAX_FOTOS || !!processando} onClick={() => camRef.current.click()}><Icone nome="camera" />Tirar foto</button>
              <button type="button" className="btn" disabled={t.fotos.length >= MAX_FOTOS || !!processando} onClick={() => galRef.current.click()}><Icone nome="imagem" />Galeria</button>
            </div>
            <input ref={camRef} type="file" accept="image/*" capture="environment" hidden onChange={e => { const fs = e.target.files; adicionarFotos(fs, 'camera').finally(() => { e.target.value = ''; }); }} />
            <input ref={galRef} type="file" accept="image/*" multiple hidden onChange={e => { const fs = e.target.files; adicionarFotos(fs, 'galeria').finally(() => { e.target.value = ''; }); }} />
            <div className="grade">
              {t.fotos.map((c, i) => (
                <figure key={c}>
                  {urls[c] && <img src={urls[c]} alt={`Foto ${i + 1}`} />}
                  {legendaFoto((t.fotosInfo || {})[c]) && <figcaption>{legendaFoto((t.fotosInfo || {})[c])}</figcaption>}
                  <button type="button" className="x" aria-label={`Remover foto ${i + 1}`} onClick={() => removerFoto(c)}><Icone nome="fechar" tamanho="20" /></button>
                </figure>
              ))}
            </div>
            <p className="dica" role="status" style={{ marginTop: 10 }}>{processando || `${t.fotos.length} de ${MAX_FOTOS} fotos (mínimo ${MIN_FOTOS}).`}</p>
          </section>
        )}

        {atual === 'operadores' && (
          <section className="sec">
            <h2>Operadores</h2>
            <p className="dica">Um bloco por operador, sem limite de quantidade. CPF no formato 000.000.000-00.</p>
            {t.operadores.map((o, i) => {
              const cpfRuim = o.cpf.length === 14 && !cpfValido(o.cpf);
              return (
                <div className="op" key={o.k}>
                  <div className="op-cab">
                    <b>Operador {i + 1}</b>
                    {t.operadores.length > 1 && <button type="button" className="link" onClick={() => removerOp(o)}>Remover</button>}
                  </div>
                  <label>Nome completo<input className="maiusc" autoComplete="off" autoCapitalize="characters" value={o.nome} onChange={e => mudarOp(o.k, 'nome', e.target.value)} /></label>
                  <div className="dois empilha">
                    <label>CPF<input inputMode="numeric" maxLength={14} placeholder="000.000.000-00" autoComplete="off" value={o.cpf} onChange={e => mudarOp(o.k, 'cpf', e.target.value)} /></label>
                    <label>Função (opcional)<input autoComplete="off" value={o.funcao} onChange={e => mudarOp(o.k, 'funcao', e.target.value)} /></label>
                  </div>
                  {cpfRuim && <span className="erro-campo">CPF inválido. Confira os números.</span>}
                </div>
              );
            })}
            <button type="button" className="btn larg tracejado" onClick={() => alterar(prev => ({ operadores: [...prev.operadores, novoOp()] }))}><Icone nome="mais" />Adicionar operador</button>
          </section>
        )}

        {atual === 'avaliacao' && (
          <section className="sec">
            <h2>Haverá prova?</h2>
            <p className="dica">Em alguns locais aplicamos a prova; em outros, só o treinamento prático. Escolha para continuar.</p>
            <div className="escolha-prova">
              <button type="button" className="btn-escolha" aria-pressed={comProva(t) === true} onClick={() => escolherProva(true)}>
                <b>Sim, haverá prova</b>
                <span>Segue para a prova (celular ou papel). Certificado só para quem for aprovado.</span>
              </button>
              <button type="button" className="btn-escolha" aria-pressed={comProva(t) === false} onClick={() => escolherProva(false)}>
                <b>Não, só a prática</b>
                <span>Vai direto para as fotos da prática e depois para a assinatura de cada operador.</span>
              </button>
            </div>
          </section>
        )}

        {atual === 'prova' && <EtapaProva id={id} t={t} alterar={alterar} api={api} online={online} carregarLogo={carregarLogo} sincronizar={sincronizar} lerFoto={lerFoto} obterMapa={obterMapa} />}

        {atual === 'assinaturas' && (
          <>
            <section className="sec">
              <h2>Resumo</h2>
              <dl className="resumo">
                <dt>Cliente</dt><dd>{t.cliente}</dd>
                <dt>Local</dt><dd>{t.local} — {t.cidade}/{t.uf}</dd>
                <dt>Data</dt><dd>{fmtData(t.data)}</dd>
                <dt>E-mails</dt><dd>{listaEmails(t.emailCliente).join(', ') || 'não informado (só Kimtech)'}</dd>
                <dt>Fabricantes</dt><dd>{t.fabricantes.join(' / ')}</dd>
                <dt>Máquinas</dt><dd>{t.maquinas.join(' / ')}</dd>
                <dt>Prova</dt><dd>{semProva ? `Sem prova (só prática) · ${nAprovados} aprovado(s) de ${t.operadores.length}` : `${nAprovados} aprovado(s) de ${t.operadores.length}`}</dd>
                <dt>Fotos</dt><dd>{t.fotos.length}</dd>
              </dl>
            </section>
            <section className="sec">
              <h2>Assinaturas</h2>
              <p className="dica">{nAssin} de {t.operadores.length} assinaturas coletadas. Todos assinam a lista de presença, inclusive quem foi reprovado; certificado só para aprovados.</p>
              {semProva
                ? <p className="dica">Sem prova: todos saem <b>aprovados na prática</b>. Se alguém não concluiu a prática, toque em <b>Reprovar</b> no nome dele. Cada operador assina aqui: com o dedo na tela ou, no notebook, pelo touchpad ou mouse segurando o clique.</p>
                : <p className="dica">Quem fez a prova <b>pelo celular</b> já assina no próprio celular, ao terminar. Quem fez <b>no papel</b> (ou não fez prova) assina aqui: com o dedo na tela ou, no notebook, pelo touchpad ou mouse segurando o clique.</p>}
              <ul className="assin">
                {t.operadores.map(o => {
                  const chave = (t.assinaturas || {})[o.k];
                  const doCelular = !!(chave && (t.assinaturasQr || {})[o.k]);
                  const pr = semProva ? null : (t.provas || {})[o.k];
                  const esperaCelular = !chave && pr && pr.modo === 'qr';
                  const aprovPratica = semProva && resultadoDoOperador(t, o);
                  const res = semProva
                    ? { txt: aprovPratica ? 'Aprovado na prática' : 'Reprovado na prática (sem certificado)', cls: aprovPratica ? 'ok' : 'err' }
                    : textoResultado(pr, (t.decisoes || {})[o.k]);
                  return (
                    <li key={o.k}>
                      <div><b>{o.nome}</b><small>{o.cpf}</small><small className={`res ${res.cls}`}>{res.txt}</small>
                        {doCelular && <small className="assinou">Assinou no celular dele</small>}
                        {esperaCelular && <small className="res pend">Aguardando assinatura no celular</small>}
                        {semProva && <button type="button" className="link" onClick={() => alternarPratica(o)}>{aprovPratica ? 'Reprovar' : 'Desfazer reprovação'}</button>}
                      </div>
                      {chave && urls[chave] && <img src={urls[chave]} alt={`Assinatura de ${o.nome}`} />}
                      <button type="button" className={`btn peq${chave || esperaCelular ? '' : ' prim'}`} onClick={() => setAssinando(o.k)}>{chave ? 'Refazer' : esperaCelular ? 'Assinar aqui' : 'Assinar'}</button>
                    </li>
                  );
                })}
              </ul>
              {temSessao && !semProva && t.operadores.some(o => !(t.assinaturas || {})[o.k] && ((t.provas || {})[o.k] || {}).modo === 'qr') && (
                <button type="button" className="btn peq larg" style={{ marginTop: 10 }} disabled={!online || !api}
                  onClick={() => sincronizar().catch(e => setErros(['Não foi possível buscar as assinaturas agora. ' + (e.message || '')]))}>Buscar assinaturas do celular</button>
              )}
            </section>
          </>
        )}

        {/* Disponível em qualquer etapa: um rascunho incompleto também precisa poder ser descartado */}
        <button type="button" className="link perigo" onClick={descartar}><Icone nome="lixeira" tamanho="18" />Descartar este treinamento</button>
      </main>

      <nav className="barra">
        {iPasso > 0 && <button type="button" className="btn voltar" onClick={() => irPara(lista[iPasso - 1])}><Icone nome="voltar" />Voltar</button>}
        <button type="button" className="btn prim" onClick={avancar} disabled={!!processando}>
          {iPasso === lista.length - 1 ? <><Icone nome="enviar" />Finalizar e enviar</> : <>Avançar<Icone nome="avancar" /></>}
        </button>
      </nav>

      {assinando && (
        <PadAssinatura
          nome={(t.operadores.find(o => o.k === assinando) || {}).nome || ''}
          aoConfirmar={salvarAssinatura}
          aoCancelar={() => setAssinando(null)}
        />
      )}
    </>
  );
}
