// Armazenamento no aparelho (IndexedDB). As gravações usam durabilidade "strict"
// (o navegador só confirma depois de gravar em disco), para não perder dados.
//  treinamentos  o treinamento (rascunho, fila de envio, enviados)
//  arquivos      fotos, assinaturas, fotos da folha e PDFs (Blob)
//  nuvem         (v2) situação da cópia na nuvem de cada treinamento: versão, horário, conflito.
//                Fica separado do treinamento para o editor nunca sobrescrever a versão com um valor antigo.
const NOME = 'pemt';
const VERSAO = 2;
let conexao = null;

function abrir() {
  if (!conexao) {
    conexao = new Promise((ok, no) => {
      const r = indexedDB.open(NOME, VERSAO);
      r.onupgradeneeded = () => {
        const db = r.result;
        if (!db.objectStoreNames.contains('treinamentos')) db.createObjectStore('treinamentos', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('arquivos')) {
          const s = db.createObjectStore('arquivos', { keyPath: 'chave' });
          s.createIndex('porTreinamento', 'treinamentoId');
        }
        if (!db.objectStoreNames.contains('nuvem')) db.createObjectStore('nuvem', { keyPath: 'id' });
      };
      r.onsuccess = () => {
        const db = r.result;
        // Outra aba abriu uma versão mais nova do app: libera o banco para a atualização acontecer
        db.onversionchange = () => { db.close(); conexao = null; };
        ok(db);
      };
      r.onerror = () => { conexao = null; no(r.error); };
    });
  }
  return conexao;
}

const pedido = r => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
const concluir = t => new Promise((ok, no) => {
  t.oncomplete = () => ok();
  t.onerror = () => no(t.error);
  t.onabort = () => no(t.error || new Error('Gravação no aparelho cancelada.'));
});
const escrita = (db, lojas) => db.transaction(lojas, 'readwrite', { durability: 'strict' });

// Cada gravação de arquivo nova ganha uma "revisão". A sincronização com a nuvem usa isso para saber
// se o arquivo (ex.: assinatura refeita) mudou enquanto ele subia.
export function comRevisao(loja, valor) {
  if (loja !== 'arquivos' || !valor || valor.rev) return valor;
  return { ...valor, rev: Math.random().toString(36).slice(2) + Date.now().toString(36) };
}

export async function put(loja, valor) {
  valor = comRevisao(loja, valor);
  const db = await abrir();
  const t = escrita(db, loja);
  t.objectStore(loja).put(valor);
  await concluir(t);
}

export async function get(loja, chave) {
  const db = await abrir();
  return pedido(db.transaction(loja).objectStore(loja).get(chave));
}

export async function todos(loja) {
  const db = await abrir();
  return pedido(db.transaction(loja).objectStore(loja).getAll());
}

export async function del(loja, chave) {
  const db = await abrir();
  const t = escrita(db, loja);
  t.objectStore(loja).delete(chave);
  await concluir(t);
}

export async function arquivosDe(treinamentoId) {
  const db = await abrir();
  return pedido(db.transaction('arquivos').objectStore('arquivos').index('porTreinamento').getAll(treinamentoId));
}

export async function apagarTreinamento(id) {
  const db = await abrir();
  const t = escrita(db, ['treinamentos', 'arquivos', 'nuvem']);
  t.objectStore('treinamentos').delete(id);
  t.objectStore('nuvem').delete(id);
  const r = t.objectStore('arquivos').index('porTreinamento').getAllKeys(id);
  r.onsuccess = () => { for (const k of r.result) t.objectStore('arquivos').delete(k); };
  await concluir(t);
}
