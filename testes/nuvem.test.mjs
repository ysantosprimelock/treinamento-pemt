// Testes da sincronização entre aparelhos (src/lib/nuvem.js) + envio final reaproveitando a nuvem (sync.js).
// Dois "aparelhos" (A = celular, B = computador) com o mesmo login, cada um com o seu banco local,
// falando com o mesmo Supabase falso. Rodar: npm run test:nuvem
import fs from 'node:fs';
import { criarNuvem, nomeAparelho } from '../src/lib/nuvem.js';
import { criarSync } from '../src/lib/sync.js';
import { criarDbMemoria } from './db-memoria.mjs';
import { criarServidor } from './servidor-falso.mjs';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ok  ', m); } else { fail++; console.log('  FALHA', m); } };
const fx = n => new Blob([fs.readFileSync(new URL('./fixtures/' + n, import.meta.url))], { type: n.endsWith('.png') ? 'image/png' : 'image/jpeg' });

const UID = 'U1';
const srv = criarServidor();
let relogio = 1_000_000;
const agora = () => (relogio += 10);

function aparelho(nome) {
  const db = criarDbMemoria();
  const sb = srv.cliente(UID);
  const estados = { atual: {} };
  const nuvem = criarNuvem({ supabase: sb, db, agora, aparelho: nome, online: () => sb._ap.online, aoMudar: e => { estados.atual = e; } });
  const sync = criarSync({ supabase: sb, db, agora });
  return { db, sb, nuvem, sync, estados, offline: () => { sb._ap.online = false; }, onlineDe: () => { sb._ap.online = true; } };
}
const A = aparelho('Android · Chrome');
const B = aparelho('Windows · Edge');

async function novoRascunho(ap, id) {
  const fotos = [];
  for (let i = 1; i <= 3; i++) {
    const chave = `${id}:foto:f${i}`;
    await ap.db.put('arquivos', { chave, treinamentoId: id, tipo: 'foto', blob: fx(`foto-${i}.jpg`) });
    fotos.push(chave);
  }
  const operadores = [{ k: 'k1', nome: 'JOSE DA SILVA', cpf: '529.982.247-25', funcao: '' }, { k: 'k2', nome: 'MARIA SOUZA', cpf: '123.456.789-09', funcao: '' }];
  const assinaturas = {};
  for (const o of operadores) {
    const chave = `${id}:ass:${o.k}`;
    await ap.db.put('arquivos', { chave, treinamentoId: id, tipo: 'assinatura', blob: fx(o.k === 'k1' ? 'assinatura-1.png' : 'assinatura-2.png') });
    assinaturas[o.k] = chave;
  }
  const t = { id, userId: UID, status: 'rascunho', criadoEm: agora(), atualizadoEm: agora(), cliente: 'ACME', local: 'PATIO', cidade: 'FORTALEZA', uf: 'CE',
    data: '2026-11-26', emailCliente: '', fabricantes: ['Genie'], maquinas: ['GS-1930'], fotos, operadores, assinaturas, provas: {}, decisoes: {}, provaSessao: null };
  await ap.db.put('treinamentos', t);
  return t;
}
const editar = async (ap, id, mud) => { const t = await ap.db.get('treinamentos', id); await ap.db.put('treinamentos', { ...t, ...mud, atualizadoEm: agora() }); };
const local = (ap, id) => ap.db.get('treinamentos', id);
const meta = (ap, id) => ap.db.get('nuvem', id);
const naNuvem = id => srv.rascunhos.get(id);
const arquivosNuvem = id => [...srv.storage.keys()].filter(c => c.startsWith(`${UID}/${id}/`));

console.log('\n1. Celular cria e o treinamento vai para a nuvem');
await novoRascunho(A, 'T1');
let r = await A.nuvem.sincronizar();
ok(r.enviados === 1, 'celular envia 1 treinamento em andamento');
ok(naNuvem('T1') && naNuvem('T1').versao === 1 && naNuvem('T1').situacao === 'rascunho', 'nuvem tem o rascunho na versão 1');
ok(arquivosNuvem('T1').length === 5, '3 fotos + 2 assinaturas na pasta definitiva do treinamento');
ok(arquivosNuvem('T1').every(c => /\/(fotos|assinaturas)\/[^/]+\.(jpg|png)$/.test(c)), 'arquivos nas pastas fotos/ e assinaturas/: ' + arquivosNuvem('T1')[0]);
ok(naNuvem('T1').aparelho === 'Android · Chrome', 'nuvem registra qual aparelho gravou');
ok(!('__arquivos' in (await local(A, 'T1'))), 'manifesto de arquivos não vaza para o treinamento local');
ok(A.estados.atual.T1 && A.estados.atual.T1.fase === 'nuvem' && A.estados.atual.T1.salvoEm, 'interface recebe "salvo na nuvem" com horário');
r = await A.nuvem.sincronizar();
ok(r.enviados === 0 && srv.rascunhos.get('T1').versao === 1, 'sem alteração, não envia de novo');

console.log('\n2. Computador entra com o mesmo login e puxa o que estava sendo feito');
r = await B.nuvem.sincronizar();
ok(r.baixados === 1, 'computador baixa 1 treinamento');
const tB = await local(B, 'T1');
ok(tB && tB.status === 'rascunho' && tB.cliente === 'ACME' && tB.operadores.length === 2, 'dados do treinamento iguais aos do celular');
const arqB = await B.db.arquivosDe('T1');
ok(arqB.length === 5 && arqB.every(a => a.blob && a.blob.size > 0 && a.enviadoPath), 'fotos e assinaturas baixadas para o computador');
ok((await B.db.get('arquivos', 'T1:foto:f2')).blob.size === fx('foto-2.jpg').size, 'foto baixada é a mesma (tamanho confere)');
ok((await meta(B, 'T1')).versao === 1, 'computador sabe que está na versão 1');

console.log('\n3. Edita no computador, celular recebe');
await B.db.del('arquivos', 'T1:foto:f3');
await editar(B, 'T1', { cliente: 'ACME BRASIL', fotos: ['T1:foto:f1', 'T1:foto:f2'] });
r = await B.nuvem.sincronizar();
ok(r.enviados === 1 && naNuvem('T1').versao === 2, 'computador envia a versão 2');
ok(arquivosNuvem('T1').length === 4, 'foto removida também é apagada da nuvem');
r = await A.nuvem.sincronizar();
ok(r.baixados === 1 && (await local(A, 'T1')).cliente === 'ACME BRASIL', 'celular recebe a alteração do computador');
ok(!(await A.db.get('arquivos', 'T1:foto:f3')), 'foto removida no computador some do celular');

console.log('\n4. Conflito: os dois mudam ao mesmo tempo');
A.offline();
await editar(A, 'T1', { local: 'PATIO DO CELULAR' });
r = await A.nuvem.sincronizar();
ok(r.pulou, 'sem internet, o celular não tenta sincronizar');
await editar(B, 'T1', { local: 'GALPAO DO COMPUTADOR' });
await B.nuvem.sincronizar();
ok(naNuvem('T1').versao === 3, 'computador gravou a versão 3');
A.onlineDe();
r = await A.nuvem.sincronizar();
ok(r.conflitos === 1, 'celular detecta o conflito');
ok(naNuvem('T1').dados.local === 'GALPAO DO COMPUTADOR', 'nada foi sobrescrito em silêncio');
ok((await local(A, 'T1')).local === 'PATIO DO CELULAR', 'a versão do celular continua no celular');
ok(A.estados.atual.T1.fase === 'conflito' && A.estados.atual.T1.conflito.aparelho === 'Windows · Edge', 'interface mostra o conflito e o aparelho');
await A.nuvem.resolver('T1', 'aparelho');
ok(naNuvem('T1').versao === 4 && naNuvem('T1').dados.local === 'PATIO DO CELULAR', '"Manter deste aparelho" grava a versão do celular');
ok(!(await meta(A, 'T1')).conflito && A.estados.atual.T1.fase === 'nuvem', 'conflito resolvido no celular');
r = await B.nuvem.sincronizar();
ok((await local(B, 'T1')).local === 'PATIO DO CELULAR', 'computador recebe a versão escolhida');

B.offline();
await editar(B, 'T1', { cidade: 'CAUCAIA' });
await editar(A, 'T1', { cidade: 'MARACANAU' });
await A.nuvem.sincronizar();
B.onlineDe();
r = await B.nuvem.sincronizar();
ok(r.conflitos === 1, 'segundo conflito, agora no computador');
await B.nuvem.resolver('T1', 'nuvem');
ok((await local(B, 'T1')).cidade === 'MARACANAU' && !(await meta(B, 'T1')).conflito, '"Usar a da nuvem" substitui a versão local');

console.log('\n5. Assinatura refeita');
const antes = arquivosNuvem('T1').find(c => c.includes('/assinaturas/ass-k1'));
await A.db.put('arquivos', { chave: 'T1:ass:k1', treinamentoId: 'T1', tipo: 'assinatura', blob: fx('assinatura-3.png') });
await editar(A, 'T1', {});
await A.nuvem.sincronizar();
const depois = arquivosNuvem('T1').find(c => c.includes('/assinaturas/ass-k1'));
ok(depois && depois !== antes && !srv.storage.has(antes), 'nova assinatura sobe com outro nome e a antiga é apagada');
await B.nuvem.sincronizar();
ok((await B.db.get('arquivos', 'T1:ass:k1')).blob.size === fx('assinatura-3.png').size, 'computador recebe a assinatura refeita');

console.log('\n6. Arquivo trocado enquanto subia não é marcado como enviado');
await novoRascunho(A, 'T5');
let trocou = false;
srv.aoUpload = async caminho => {
  if (!trocou && caminho.includes('/T5/assinaturas/ass-k2')) {
    trocou = true;
    await A.db.put('arquivos', { chave: 'T5:ass:k2', treinamentoId: 'T5', tipo: 'assinatura', blob: fx('assinatura-3.png') });
  }
};
await A.nuvem.sincronizar();
srv.aoUpload = null;
ok(trocou && !(await A.db.get('arquivos', 'T5:ass:k2')).enviadoPath, 'assinatura refeita durante o envio continua pendente');
await editar(A, 'T5', {});
await A.nuvem.sincronizar();
const assT5 = (await A.db.get('arquivos', 'T5:ass:k2')).enviadoPath;
ok(assT5 && srv.storage.get(assT5).size === fx('assinatura-3.png').size, 'na rodada seguinte sobe a assinatura certa');

console.log('\n7. Editor aberto não é substituído por baixo');
await B.nuvem.sincronizar();
await editar(B, 'T5', { local: 'MUDOU NO COMPUTADOR' });
await B.nuvem.sincronizar();
r = await A.nuvem.sincronizar({ emEdicao: 'T5' });
ok(r.conflitos === 1 && (await local(A, 'T5')).local === 'PATIO', 'treinamento aberto no editor vira conflito em vez de ser trocado');
await A.nuvem.resolver('T5', 'nuvem');
ok((await local(A, 'T5')).local === 'MUDOU NO COMPUTADOR', 'instrutor escolhe carregar a versão nova');

console.log('\n8. Celular finaliza e descarrega; computador envia');
await editar(A, 'T1', { status: 'pronto', finalizadoEm: agora() });
await A.nuvem.sincronizar();
ok(naNuvem('T1').situacao === 'finalizado', 'nuvem guarda que o treinamento foi finalizado');
A.offline(); // bateria acabou
r = await B.nuvem.sincronizar();
ok((await local(B, 'T1')).status === 'pronto', 'computador coloca o treinamento finalizado na fila de envio');
const nUploads = srv.chamadas.filter(c => c[0] === 'upload').length;
const env = await B.sync.sincronizar({ ignorarEspera: true });
ok(env.enviados === 1 && srv.treinamentos.has('T1'), 'computador registra o treinamento');
const novos = srv.chamadas.filter(c => c[0] === 'upload').slice(nUploads).map(c => c[1]);
ok(novos.length === 1 && novos[0].endsWith('/lista-presenca.pdf'), 'envio final reaproveita fotos e assinaturas da nuvem (só sobe a lista em PDF)');
const pay = srv.treinamentos.get('T1').payload;
ok(pay.fotos.length === 2 && pay.fotos.every(c => srv.storage.has(c)) && pay.participantes.every(p => srv.storage.has(p.assinatura_path)), 'registro aponta para os arquivos que já estavam na nuvem');
ok(!naNuvem('T1'), 'rascunho some da nuvem depois do registro');
A.onlineDe();
const nUp2 = srv.chamadas.filter(c => c[0] === 'upload').length;
const envA = await A.sync.sincronizar({ ignorarEspera: true });
ok(envA.enviados === 1 && (await local(A, 'T1')).status === 'enviado', 'celular volta e percebe que já foi enviado');
ok(srv.chamadas.filter(c => c[0] === 'upload').length === nUp2 && srv.treinamentos.size === 1, 'sem subir nada de novo e sem duplicar');

console.log('\n9. Enviado por outro aparelho: some da lista em andamento');
await novoRascunho(A, 'T3');
await A.nuvem.sincronizar();
await B.nuvem.sincronizar();
await editar(B, 'T3', { status: 'pronto', finalizadoEm: agora() });
await B.nuvem.sincronizar();
await B.sync.sincronizar({ ignorarEspera: true });
ok(srv.treinamentos.has('T3'), 'computador enviou o T3');
await A.nuvem.sincronizar();
ok((await local(A, 'T3')).status === 'enviado', 'no celular, o T3 passa para "Enviados"');

console.log('\n10. Descartar sem internet e em outro aparelho');
await novoRascunho(A, 'T2');
await A.nuvem.sincronizar();
await B.nuvem.sincronizar();
ok(await local(B, 'T2'), 'computador tem o T2');
A.offline();
await A.nuvem.descartar('T2');
ok(!(await local(A, 'T2')) && (await meta(A, 'T2')).excluir, 'descartado no celular sem internet fica marcado para apagar');
ok(naNuvem('T2'), 'nuvem ainda tem o T2 (celular está sem internet)');
A.onlineDe();
await A.nuvem.sincronizar();
ok(!naNuvem('T2') && arquivosNuvem('T2').length === 0, 'internet volta: rascunho e arquivos apagados da nuvem');
ok(!(await local(A, 'T2')), 'e o celular não baixa de novo o que descartou');
r = await B.nuvem.sincronizar();
ok(r.conflitos === 1 && B.estados.atual.T2.conflito.removido, 'computador avisa que foi descartado em outro aparelho');
await B.nuvem.resolver('T2', 'nuvem');
ok(!(await local(B, 'T2')), '"Descartar também" apaga do computador');

console.log('\n11. Envio imediato após alteração no editor');
await novoRascunho(A, 'T6');
await A.nuvem.enviarAgora('T6');
ok(naNuvem('T6') && naNuvem('T6').versao === 1, 'alteração sobe sem esperar o ciclo de 1 minuto');
A.offline();
await editar(A, 'T6', { cliente: 'OFFLINE' });
A.nuvem.agendar('T6');
await new Promise(ok => setTimeout(ok, 50));
ok(A.estados.atual.T6.fase === 'pendente', 'sem internet, a interface mostra "pendente"');
A.onlineDe();

console.log('\n12. Nome do aparelho');
ok(nomeAparelho('Mozilla/5.0 (Linux; Android 14; SM-A546E) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36') === 'Android · Chrome', 'Android · Chrome');
ok(nomeAparelho('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36 Edg/131.0') === 'Windows · Edge', 'Windows · Edge');
ok(nomeAparelho('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1') === 'iPhone · Safari', 'iPhone · Safari');

console.log(`\n${pass} ok, ${fail} falha(s)`);
process.exit(fail ? 1 : 0);
