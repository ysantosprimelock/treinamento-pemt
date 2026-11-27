// Rodar: npm run test:appscript
// Testa as partes novas do Apps Script com os serviços do Google simulados
import fs from 'node:fs';
import vm from 'node:vm';
import crypto from 'node:crypto';
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ok  ', m); } else { fail++; console.log('  FALHA', m); } };
const log = { rpcs: [], fetches: [], emails: [], trocas: [] };
let qrFalha = false, temCaixaQr = true;
function forma(texto) {
  return { getPageElementType: () => 'SHAPE', asShape() { return this; }, getText: () => ({ asString: () => texto, setText: t => log.trocas.push(['texto', texto, t]) }),
    replaceWithImage: b => log.trocas.push(['imagem', texto, b.nome]) };
}
const ctx = {
  console, Logger: { log() {} },
  PropertiesService: { getScriptProperties: () => ({ getProperty: k => ({ SUPABASE_SECRET_KEY: 'sb_secret_x' })[k] || null }) },
  UrlFetchApp: { fetch(url, op) {
    log.fetches.push(url);
    if (url.includes('quickchart')) return qrFalha ? { getResponseCode: () => 500 } : { getResponseCode: () => 200, getBlob: () => ({ nome: 'qr', setName() { return this; } }) };
    if (url.includes('/rpc/')) { log.rpcs.push([url.split('/rpc/')[1], JSON.parse(op.payload)]); return { getResponseCode: () => 200, getContentText: () => 'null' }; }
    throw new Error('url inesperada ' + url);
  } },
  Utilities: { DigestAlgorithm: { SHA_256: 'sha256' }, computeDigest: (alg, bytes) => [...crypto.createHash('sha256').update(Buffer.from(bytes)).digest()].map(b => (b > 127 ? b - 256 : b)) },
  SlidesApp: { PageElementType: { SHAPE: 'SHAPE', GROUP: 'GROUP' }, openById: () => ({
    getSlides: () => [{ getPageElements: () => [...(temCaixaQr ? [forma('{{QR_CODE}}')] : []), forma('{{ASSINATURA_ALUNO}}')] }],
    replaceAllText: (a, b) => log.trocas.push(['campo', a, b]), saveAndClose() {} }) },
  DriveApp: { getFileById: () => ({ makeCopy: () => ({ getId: () => 'c1', getAs: () => ({ setName() { return this; } }), setTrashed() {} }) }) },
  MimeType: { PDF: 'pdf' }
};
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(new URL('../apps-script/Codigo.gs', import.meta.url), 'utf8'), ctx);
const pasta = { createFile: () => ({ getUrl: () => 'https://drive/x', getBlob: () => ({ getBytes: () => [1, 2, 3] }) }) };

ok(vm.runInContext("codigoFormatado_('3F9A12BC7E04')", ctx) === '3F9A-12BC-7E04' && vm.runInContext("codigoFormatado_(undefined)", ctx) === '', 'código formatado XXXX-XXXX-XXXX');
ctx.__campos = { NOME: 'JOSE', CODIGO: '3F9A-12BC-7E04' };
vm.runInContext("gerarCertificadoPdf_(__campos, { nome: 'ass' }, { createFile: () => ({}) }, 'a.pdf', qrCode_(URL_VERIFICACAO + '3F9A12BC7E04'))", ctx);
ok(log.fetches.some(u => u.includes('quickchart.io/qr') && u.includes(encodeURIComponent('https://treinamento.kimtechmanutencao.com.br/?v=3F9A12BC7E04'))), 'QR aponta para a página de verificação com o código');
ok(log.trocas.some(t => t[0] === 'imagem' && t[1] === '{{QR_CODE}}' && t[2] === 'qr'), 'caixa {{QR_CODE}} vira a imagem do QR');
ok(log.trocas.some(t => t[0] === 'campo' && t[1] === '{{CODIGO}}' && t[2] === '3F9A-12BC-7E04'), '{{CODIGO}} vira o código');
ok(log.trocas.some(t => t[0] === 'imagem' && t[1] === '{{ASSINATURA_ALUNO}}'), 'assinatura continua sendo colocada');
log.trocas = []; qrFalha = true;
vm.runInContext("gerarCertificadoPdf_(__campos, { nome: 'ass' }, { createFile: () => ({}) }, 'a.pdf', qrCode_('x'))", ctx);
ok(log.trocas.some(t => t[0] === 'texto' && t[1] === '{{QR_CODE}}' && t[2] === 'Código: 3F9A-12BC-7E04'), 'serviço do QR fora do ar: sai com o código escrito (não trava)');
log.trocas = []; temCaixaQr = false; qrFalha = false;
vm.runInContext("gerarCertificadoPdf_(__campos, { nome: 'ass' }, { createFile: () => ({}) }, 'a.pdf', null)", ctx);
ok(!log.trocas.some(t => t[1] === '{{QR_CODE}}') && log.trocas.some(t => t[1] === '{{ASSINATURA_ALUNO}}'), 'modelo antigo (sem {{QR_CODE}}): certificado sai como antes');
ctx.__pdf = pasta.createFile();
vm.runInContext("registrarHash_('P1', __pdf)", ctx);
const h = log.rpcs.find(r => r[0] === 'cert_registrar_hash');
ok(h && h[1].p_sha === crypto.createHash('sha256').update(Buffer.from([1, 2, 3])).digest('hex') && h[1].p_participante === 'P1', 'hash SHA-256 do certificado enviado em hexadecimal correto');
ctx.UrlFetchApp.fetch = () => { throw new Error('função não existe'); };
let quebrou = false; try { vm.runInContext("registrarHash_('P1', __pdf)", ctx); } catch { quebrou = true; }
ok(!quebrou, 'sem o SQL 11: falha do hash não interrompe os certificados');
console.log(`\n${pass} ok, ${fail} falha(s)`);
process.exit(fail ? 1 : 0);
