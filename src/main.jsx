import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import ProvaAluno from './telas/ProvaAluno';
import Verificar from './telas/Verificar';
import './styles.css';

// Link do QR code: <endereço do app>?prova=<token> abre só a prova do operador (sem login)
// QR do certificado: <endereço do app>?v=<código> abre a verificação pública (sem login)
const params = new URLSearchParams(window.location.search);
const tokenProva = params.get('prova');
const verificacao = params.has('v') || params.has('verificar');

createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    {tokenProva ? <ProvaAluno token={tokenProva} /> : verificacao ? <Verificar codigo={params.get('v') || ''} /> : <App />}
  </React.StrictMode>
);

// O celular do operador e quem verifica um certificado não precisam instalar nada: o service worker é só do app do instrutor
if (!tokenProva && !verificacao && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register(import.meta.env.BASE_URL + 'sw.js').catch(err => console.error('SW:', err));
  });
}
