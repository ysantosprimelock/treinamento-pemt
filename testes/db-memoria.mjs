// Banco local em memória com a mesma interface de src/lib/db.js (para testes sem IndexedDB).
// Cada aparelho simulado tem o seu. Copia os objetos na gravação e na leitura, como o IndexedDB.
import { comRevisao } from '../src/lib/db.js';

export function criarDbMemoria() {
  const lojas = { treinamentos: new Map(), arquivos: new Map(), nuvem: new Map() };
  const chaveDe = (loja, v) => (loja === 'arquivos' ? v.chave : v.id);
  const copia = v => (v === undefined ? undefined : structuredClone(v));
  return {
    _lojas: lojas,
    put: async (loja, valor) => { const v = comRevisao(loja, valor); lojas[loja].set(chaveDe(loja, v), copia(v)); },
    get: async (loja, chave) => copia(lojas[loja].get(chave)),
    todos: async loja => [...lojas[loja].values()].map(copia),
    del: async (loja, chave) => { lojas[loja].delete(chave); },
    arquivosDe: async id => [...lojas.arquivos.values()].filter(a => a.treinamentoId === id).map(copia),
    apagarTreinamento: async id => {
      lojas.treinamentos.delete(id);
      lojas.nuvem.delete(id);
      for (const [k, a] of lojas.arquivos) if (a.treinamentoId === id) lojas.arquivos.delete(k);
    }
  };
}
