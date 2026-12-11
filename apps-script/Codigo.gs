/**
 * Treinamento PEMT - sincronização Supabase -> Google Drive (Google Apps Script)
 *
 * O Supabase é a fonte oficial dos dados. Este script roda sozinho (gatilho de tempo) e,
 * para cada treinamento pendente:
 *   1. reserva o treinamento no banco (drive_reservar_proximo);
 *   2. baixa fotos e assinaturas do Storage privado;
 *   3. cria  Treinamentos / <Cliente> / <AAAA-MM-DD - Cidade-UF> / (Fotos, Assinaturas, Provas, PDF);
 *      "Provas" guarda o comprovante de prova de cada operador que respondeu a prova (não vai por e-mail);
 *   4. copia a lista de presença em PDF gerada pelo app (se não existir, gera uma no Google Docs);
 *   5. avisa o banco (drive_concluir) ou registra a falha (drive_falhar) para tentar de novo.
 * Depois, para quem já está no Drive, gera um certificado por operador a partir do modelo no
 * Google Slides (só para os APROVADOS), salva em <pasta do treinamento>/Certificados e envia por
 * e-mail ao cliente (com cópia para a Kimtech). Os não aprovados aparecem citados no e-mail, sem certificado.
 *
 * Única propriedade obrigatória (Configurações do projeto > Propriedades do script):
 *   SUPABASE_SECRET_KEY   chave secreta do Supabase (sb_secret_... ou service_role). NUNCA vai para o app.
 * Opcionais (sobrescrevem os valores padrão abaixo): SUPABASE_URL, ROOT_ID.
 *
 * Primeiro uso: 1) testarConexao()  2) configurar()  3) sincronizar() manualmente.
 *
 * Versão 7.1 (requer o SQL 11 no Supabase):
 *   - QR code de verificação no certificado: no modelo do Slides, uma caixa com o texto {{QR_CODE}}
 *     vira a imagem do QR, e {{CODIGO}} vira o código (ex.: 3F9A-12BC-7E04). Se a caixa {{QR_CODE}} não
 *     existir no modelo, o certificado sai como antes. Se o serviço do QR falhar, sai só com o código.
 *   - Registra a "impressão digital" (SHA-256) de cada certificado no banco (conferência no painel).
 *   - O e-mail mostra o local do treinamento e explica a verificação pelo QR.
 *
 * Versão 7.2 (modelo de certificado v3, sem mudança no banco):
 *   - Novos campos no modelo: {{DATA_EXTENSO}}, {{INSTRUTOR}}, {{CLIENTE}}, {{EMITIDO_EM}};
 *     {{LOCAL}} passa a ser "local — cidade/UF".
 *   - O modelo pode ter mais de uma caixa {{QR_CODE}} e {{ASSINATURA_ALUNO}} (certificado e carteirinha).
 */

// Valores padrão deste projeto
const SUPABASE_URL_PADRAO = 'https://curiyfnhzqrpfljnihty.supabase.co';
const PASTA_RAIZ_ID = '1_oy_wKIHir3oWVR7qdI3E6giEfJnHgEz'; // 01. TREINAMENTOS - PEMT

// Certificados
const MODELO_CERTIFICADO_ID = '1lKj_WVrZKQQ_kieZMrUDcJ2VzkK2PSKUMd_kGCATkDg'; // Modelo Certificado - Kimtech (Google Slides)
const EMAIL_COPIA = 'adm@kimtechmanutencao.com.br';                     // recebe cópia de todo envio
const ANOS_VALIDADE = 2;
const URL_VERIFICACAO = 'https://treinamento.kimtechmanutencao.com.br/?v=';  // página pública do QR
const LIMITE_ANEXOS_BYTES = 18 * 1024 * 1024;                             // Gmail aceita até 25 MB por e-mail

const NOME_RAIZ = 'Treinamentos';
const MINUTOS_ENTRE_EXECUCOES = 5;
const MAX_POR_EXECUCAO = 5;
const ORCAMENTO_MS = 4.5 * 60 * 1000; // para antes do limite de 6 min do Apps Script

/* ------------------------------------------------------------------ */
/* Configuração inicial                                                 */
/* ------------------------------------------------------------------ */

function configurar() {
  const p = PropertiesService.getScriptProperties();
  if (!p.getProperty('SUPABASE_SECRET_KEY')) {
    throw new Error('Defina SUPABASE_SECRET_KEY nas Propriedades do script antes de rodar configurar().');
  }
  if (!p.getProperty('ROOT_ID')) p.setProperty('ROOT_ID', PASTA_RAIZ_ID);
  const raiz = DriveApp.getFolderById(p.getProperty('ROOT_ID')); // falha aqui se a conta não tiver acesso à pasta

  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'sincronizar') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('sincronizar').timeBased().everyMinutes(MINUTOS_ENTRE_EXECUCOES).create();

  Logger.log('Pasta no Drive: ' + raiz.getName() + ' - ' + raiz.getUrl());
  Logger.log('Gatilho criado: sincronizar a cada ' + MINUTOS_ENTRE_EXECUCOES + ' minutos.');
  Logger.log('Próximo passo: execute sincronizar() manualmente para testar.');
}

// Confere a conexão com o Supabase sem gravar nada no Drive.
function testarConexao() {
  const c = cfg_();
  const resp = UrlFetchApp.fetch(c.url + '/rest/v1/treinamentos?select=cliente,data_treinamento,drive_status&order=enviado_em.desc&limit=10', {
    method: 'get',
    headers: { apikey: c.key, Authorization: 'Bearer ' + c.key },
    muteHttpExceptions: true
  });
  const code = resp.getResponseCode();
  if (code !== 200) throw new Error('Supabase HTTP ' + code + ': ' + resp.getContentText().slice(0, 300));
  const linhas = JSON.parse(resp.getContentText());
  Logger.log('Conexão OK. Treinamentos no banco (últimos ' + linhas.length + '):');
  linhas.forEach(function (l) { Logger.log(' - ' + l.cliente + ' | ' + l.data_treinamento + ' | Drive: ' + l.drive_status); });
  const pasta = DriveApp.getFolderById(PropertiesService.getScriptProperties().getProperty('ROOT_ID') || PASTA_RAIZ_ID);
  Logger.log('Acesso à pasta OK: ' + pasta.getName());
}

/* ------------------------------------------------------------------ */
/* Rotina principal (chamada pelo gatilho)                              */
/* ------------------------------------------------------------------ */

function sincronizar() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) {
    Logger.log('Outra execução em andamento; saindo.');
    return;
  }
  const inicio = Date.now();
  let feitos = 0;
  try {
    while (feitos < MAX_POR_EXECUCAO && Date.now() - inicio < ORCAMENTO_MS) {
      const d = rpc_('drive_reservar_proximo', {});
      if (!d) break;
      try {
        const r = processar_(d);
        rpc_('drive_concluir', { p_id: d.id, p_pasta_url: r.pastaUrl, p_pdf_url: r.pdfUrl });
        Logger.log('OK: ' + d.cliente + ' ' + d.data + ' (' + d.id + ')');
      } catch (err) {
        console.error(err && err.stack ? err.stack : err);
        try {
          rpc_('drive_falhar', { p_id: d.id, p_erro: String(err && err.message ? err.message : err) });
        } catch (e2) { console.error(e2); }
        Logger.log('FALHA: ' + d.id + ' - ' + (err && err.message ? err.message : err));
      }
      feitos++;
    }
    if (!feitos) Logger.log('Drive: sem pendências.');

    // Certificados + e-mail (usa o tempo que sobrou)
    let certs = 0;
    while (Date.now() - inicio < ORCAMENTO_MS) {
      const c = rpc_('cert_reservar_proximo', {});
      if (!c) break;
      certs++;
      try {
        const terminou = gerarCertificados_(c, inicio);
        if (!terminou) {
          rpc_('cert_pausar', { p_id: c.id });
          Logger.log('Certificados: tempo esgotado, continua na próxima execução (' + c.id + ')');
          break;
        }
        rpc_('cert_concluir', { p_id: c.id });
        Logger.log('Certificados OK: ' + c.cliente + ' ' + c.data + ' (' + c.participantes.length + ' operador(es))');
      } catch (err) {
        console.error(err && err.stack ? err.stack : err);
        try { rpc_('cert_falhar', { p_id: c.id, p_erro: String(err && err.message ? err.message : err) }); } catch (e2) { console.error(e2); }
        Logger.log('Certificados FALHA: ' + c.id + ' - ' + (err && err.message ? err.message : err));
      }
    }
    if (!certs) Logger.log('Certificados: sem pendências.');
  } finally {
    lock.releaseLock();
  }
}

/* ------------------------------------------------------------------ */
/* Supabase                                                             */
/* ------------------------------------------------------------------ */

function cfg_() {
  const p = PropertiesService.getScriptProperties();
  const url = (p.getProperty('SUPABASE_URL') || SUPABASE_URL_PADRAO).replace(/\/+$/, '');
  const key = (p.getProperty('SUPABASE_SECRET_KEY') || '').trim();
  if (!key) throw new Error('SUPABASE_SECRET_KEY não definida nas Propriedades do script.');
  return { url: url, key: key };
}

function rpc_(nome, corpo) {
  const c = cfg_();
  const resp = UrlFetchApp.fetch(c.url + '/rest/v1/rpc/' + nome, {
    method: 'post',
    contentType: 'application/json',
    headers: { apikey: c.key, Authorization: 'Bearer ' + c.key },
    payload: JSON.stringify(corpo || {}),
    muteHttpExceptions: true
  });
  const code = resp.getResponseCode();
  const txt = resp.getContentText();
  if (code < 200 || code >= 300) throw new Error('Supabase ' + nome + ' HTTP ' + code + ': ' + txt.slice(0, 300));
  if (!txt || txt === 'null') return null;
  return JSON.parse(txt);
}

// Igual a baixar_, mas devolve null se o arquivo não existir no Storage.
function baixarSeExistir_(caminho, nome) {
  const c = cfg_();
  const codificado = caminho.split('/').map(encodeURIComponent).join('/');
  const resp = UrlFetchApp.fetch(c.url + '/storage/v1/object/authenticated/treinamentos/' + codificado, {
    method: 'get',
    headers: { apikey: c.key, Authorization: 'Bearer ' + c.key },
    muteHttpExceptions: true
  });
  const code = resp.getResponseCode();
  if (code === 200) return resp.getBlob().setName(nome);
  if (code === 400 || code === 404) return null;
  throw new Error('Storage HTTP ' + code + ' ao baixar ' + caminho);
}

function baixar_(caminho, nome) {
  const c = cfg_();
  const codificado = caminho.split('/').map(encodeURIComponent).join('/');
  const resp = UrlFetchApp.fetch(c.url + '/storage/v1/object/authenticated/treinamentos/' + codificado, {
    method: 'get',
    headers: { apikey: c.key, Authorization: 'Bearer ' + c.key },
    muteHttpExceptions: true
  });
  if (resp.getResponseCode() !== 200) {
    throw new Error('Storage HTTP ' + resp.getResponseCode() + ' ao baixar ' + caminho);
  }
  return resp.getBlob().setName(nome);
}

/* ------------------------------------------------------------------ */
/* Drive                                                                */
/* ------------------------------------------------------------------ */

function processar_(d) {
  const raiz = DriveApp.getFolderById(PropertiesService.getScriptProperties().getProperty('ROOT_ID') || PASTA_RAIZ_ID);
  const dataBR = String(d.data).split('-').reverse().join('/');
  const cliente = limparNome_(d.cliente);
  const pastaCliente = subpastaSemDiferencaDeCaixa_(raiz, cliente);

  // Retentativa sem duplicar: a pasta do treinamento é identificada pelo id (guardado na descrição)
  const marca = 'treinamento:' + d.id;
  let pasta = null;
  const it = pastaCliente.getFolders();
  while (it.hasNext()) {
    const f = it.next();
    if (f.getDescription() === marca) { pasta = f; break; }
  }
  if (pasta) {
    const filhos = pasta.getFiles();
    while (filhos.hasNext()) filhos.next().setTrashed(true);
    const subs = pasta.getFolders();
    while (subs.hasNext()) subs.next().setTrashed(true);
  } else {
    const base = d.data + ' - ' + limparNome_(d.cidade) + '-' + d.uf;
    let nome = base;
    let n = 2;
    while (pastaCliente.getFoldersByName(nome).hasNext()) nome = base + ' (' + (n++) + ')';
    pasta = pastaCliente.createFolder(nome);
    pasta.setDescription(marca);
  }

  const pFotos = pasta.createFolder('Fotos');
  const blobsFotos = d.fotos.map(function (f) {
    const blob = baixar_(f.path, 'foto-' + pad2_(f.ordem) + '.jpg');
    pFotos.createFile(blob);
    return blob;
  });

  const pAss = pasta.createFolder('Assinaturas');
  const blobsAss = d.participantes.map(function (p) {
    const blob = baixar_(p.assinatura_path, pad2_(p.ordem) + ' - ' + limparNome_(p.nome) + '.png');
    pAss.createFile(blob);
    return blob;
  });

  // Comprovantes de prova (só de quem respondeu a prova). Ficam no Drive para quando o cliente pedir.
  if (d.provas && d.provas.length) {
    const pProvas = pasta.createFolder('Provas');
    d.provas.forEach(function (pr) {
      pProvas.createFile(baixar_(pr.path, limparNome_(pad2_(pr.ordem) + ' - Prova - ' + pr.nome + ' - ' + dataBR.replace(/\//g, '-')) + '.pdf'));
    });
  }

  const nomePdf = limparNome_('Lista de presença - ' + d.cliente + ' - ' + dataBR.replace(/\//g, '-')) + '.pdf';
  // PDF gerado pelo app (padrão FOR-OPE-01-2026): fica na mesma pasta do Storage que as assinaturas
  const partes = String(d.participantes[0].assinatura_path).split('/');
  const pdfApp = baixarSeExistir_(partes[0] + '/' + partes[1] + '/lista-presenca.pdf', nomePdf);
  let pdf;
  if (pdfApp) {
    pdf = pasta.createFile(pdfApp);
  } else {
    // treinamentos enviados por versões antigas do app: gera um PDF simples no Google Docs
    const geradoEm = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'dd/MM/yyyy HH:mm');
    pdf = gerarLista_(d, dataBR, blobsAss, blobsFotos, pasta, nomePdf, geradoEm);
  }

  return { pastaUrl: pasta.getUrl(), pdfUrl: pdf.getUrl() };
}

function gerarLista_(d, dataBR, assinaturas, fotos, pasta, nomePdf, geradoEm) {
  const doc = DocumentApp.create('tmp-lista-' + d.id);
  const docId = doc.getId();
  try {
    const body = doc.getBody();
    body.clear();
    body.setPageWidth(595.28);
    body.setPageHeight(841.89);
    body.setMarginTop(36);
    body.setMarginBottom(36);
    body.setMarginLeft(40);
    body.setMarginRight(40);

    const titulo = body.getParagraphs()[0];
    titulo.setText('Lista de presença');
    titulo.setFontFamily('Arial');
    titulo.setFontSize(20);
    titulo.setBold(true);
    titulo.setForegroundColor('#14202B');
    titulo.setSpacingAfter(8);

    const info = body.appendTable([
      ['Cliente', d.cliente],
      ['Local', d.local],
      ['Cidade / UF', d.cidade + ' / ' + d.uf],
      ['Data', dataBR],
      ['Instrutor', d.instrutor],
      ['Fabricante(s)', d.fabricantes.join(' / ')],
      ['Máquina(s) / modelo(s)', d.maquinas.join(' / ')]
    ]);
    info.setBorderColor('#C9D1D9');
    info.setColumnWidth(0, 140);
    info.setColumnWidth(1, 375);
    for (let r = 0; r < info.getNumRows(); r++) {
      for (let c = 0; c < 2; c++) {
        const cell = info.getCell(r, c);
        cell.setFontFamily('Arial');
        cell.setFontSize(10);
        cell.setPaddingTop(4);
        cell.setPaddingBottom(4);
        if (c === 0) {
          cell.setBold(true);
          cell.setBackgroundColor('#EDF0F3');
        }
      }
    }

    body.appendParagraph('');

    const linhas = [['Nº', 'Nome completo', 'CPF', 'Função', 'Assinatura']];
    d.participantes.forEach(function (p, i) {
      linhas.push([String(i + 1), p.nome, p.cpf, p.funcao || '', '']);
    });
    const tab = body.appendTable(linhas);
    tab.setBorderColor('#8795A3');
    [28, 165, 90, 92, 140].forEach(function (w, i) { tab.setColumnWidth(i, w); });
    for (let r = 0; r < tab.getNumRows(); r++) {
      for (let c = 0; c < 5; c++) {
        const cell = tab.getCell(r, c);
        cell.setFontFamily('Arial');
        cell.setFontSize(r === 0 ? 10 : 9);
        cell.setPaddingTop(3);
        cell.setPaddingBottom(3);
        cell.setVerticalAlignment(DocumentApp.VerticalAlignment.CENTER);
        if (r === 0) {
          cell.setBackgroundColor('#14202B');
          cell.setForegroundColor('#FFFFFF');
          cell.setBold(true);
        }
      }
      if (r > 0) tab.getRow(r).setMinimumHeight(50);
    }
    d.participantes.forEach(function (p, i) {
      const par = tab.getCell(i + 1, 4).getChild(0).asParagraph();
      const img = par.appendInlineImage(assinaturas[i]);
      img.setWidth(120);
      img.setHeight(45);
    });

    const rodape = body.appendParagraph('Gerado pelo Kimtech - Manutenções em ' + geradoEm);
    rodape.setFontFamily('Arial');
    rodape.setFontSize(8);
    rodape.setForegroundColor('#586878');
    rodape.setSpacingBefore(8);

    if (fotos.length) {
      body.appendPageBreak();
      const h = body.appendParagraph('Registro fotográfico');
      h.setFontFamily('Arial');
      h.setFontSize(16);
      h.setBold(true);
      h.setForegroundColor('#14202B');

      const grade = [];
      for (let i = 0; i < fotos.length; i += 2) grade.push(['', '']);
      const gt = body.appendTable(grade);
      gt.setBorderWidth(0);
      gt.setColumnWidth(0, 257);
      gt.setColumnWidth(1, 258);
      fotos.forEach(function (blob, i) {
        const cell = gt.getCell(Math.floor(i / 2), i % 2);
        const img = cell.getChild(0).asParagraph().appendInlineImage(blob);
        const razao = img.getHeight() / img.getWidth();
        let w = 240;
        let hh = w * razao;
        if (hh > 210) { hh = 210; w = hh / razao; }
        img.setWidth(w);
        img.setHeight(hh);
      });
    }

    doc.saveAndClose();
    const pdfBlob = DriveApp.getFileById(docId).getAs(MimeType.PDF).setName(nomePdf);
    return pasta.createFile(pdfBlob);
  } finally {
    try { DriveApp.getFileById(docId).setTrashed(true); } catch (e) { console.error(e); }
  }
}

/* ------------------------------------------------------------------ */
/* Certificados                                                         */
/* ------------------------------------------------------------------ */

function gerarCertificados_(c, inicio) {
  const pastaTreino = DriveApp.getFolderById(idDaUrl_(c.drive_pasta_url));
  let pastaCert = null;
  if (c.cert_pasta_url) {
    try { pastaCert = DriveApp.getFolderById(idDaUrl_(c.cert_pasta_url)); } catch (e) { pastaCert = null; }
  }
  if (!pastaCert) {
    pastaCert = subpasta_(pastaTreino, 'Certificados');
    rpc_('cert_definir_pasta', { p_id: c.id, p_url: pastaCert.getUrl() });
  }

  const dataBR = String(c.data).split('-').reverse().join('/');
  const comuns = {
    MARCA: c.fabricantes.map(function (f) { return String(f).toUpperCase(); }).join(' / '),
    MODELO: c.maquinas.join(' / '),
    VALIDADE: somarAnos_(c.data, ANOS_VALIDADE),
    CIDADE: c.cidade + ' - ' + c.uf,
    LOCAL: [c.local, c.cidade + '/' + c.uf].filter(function (x) { return x; }).join(' — '),
    DATA: dataBR,
    DATA_EXTENSO: dataExtenso_(c.data),
    INSTRUTOR: String(c.instrutor || '').toUpperCase(),
    CLIENTE: c.cliente || '',
    EMITIDO_EM: Utilities.formatDate(new Date(), 'America/Fortaleza', 'dd/MM/yyyy')
  };

  for (let i = 0; i < c.participantes.length; i++) {
    const p = c.participantes[i];
    if (p.cert_url) continue; // já gerado numa execução anterior
    if (Date.now() - inicio > ORCAMENTO_MS) return false;
    const nomeArq = limparNome_('Certificado - ' + p.nome + ' - ' + dataBR.replace(/\//g, '-')) + '.pdf';
    apagarPorNome_(pastaCert, nomeArq); // sobra de uma tentativa interrompida
    const assinatura = baixar_(p.assinatura_path, 'assinatura.png');
    const codigo = codigoFormatado_(p.codigo);
    const campos = Object.assign({ NOME: p.nome, CPF: p.cpf, CODIGO: codigo, LINK_VERIFICACAO: p.codigo ? URL_VERIFICACAO + p.codigo : '' }, comuns);
    const pdf = gerarCertificadoPdf_(campos, assinatura, pastaCert, nomeArq, p.codigo ? qrCode_(URL_VERIFICACAO + p.codigo) : null);
    rpc_('cert_registrar_participante', { p_participante: p.id, p_url: pdf.getUrl() });
    registrarHash_(p.id, pdf);
  }

  if (!c.cert_email_enviado_em) {
    if (Date.now() - inicio > ORCAMENTO_MS) return false;
    enviarEmail_(c, pastaCert, dataBR);
    rpc_('cert_marcar_email', { p_id: c.id });
  }
  return true;
}

function gerarCertificadoPdf_(campos, assinaturaBlob, pasta, nomeArq, qrBlob) {
  const copia = DriveApp.getFileById(MODELO_CERTIFICADO_ID).makeCopy('tmp-certificado-' + Date.now(), pasta);
  try {
    const apres = SlidesApp.openById(copia.getId());
    // Imagens antes do replaceAllText: as caixas são achadas pelo texto exato ({{QR_CODE}}, {{ASSINATURA_ALUNO}}).
    // O modelo pode ter mais de uma de cada (certificado e carteirinha).
    acharFormas_(apres, '{{QR_CODE}}').forEach(function (forma) {
      if (qrBlob) forma.replaceWithImage(qrBlob);
      else forma.getText().setText(campos.CODIGO ? 'Código: ' + campos.CODIGO : ''); // plano B: só o código
    });
    const formasAss = acharFormas_(apres, '{{ASSINATURA_ALUNO}}');
    if (!formasAss.length) throw new Error('Campo {{ASSINATURA_ALUNO}} não encontrado no modelo do certificado.');
    formasAss.forEach(function (forma) { forma.replaceWithImage(assinaturaBlob); }); // encaixa na caixa, sem distorcer
    Object.keys(campos).forEach(function (k) { apres.replaceAllText('{{' + k + '}}', String(campos[k] == null ? '' : campos[k])); });
    apres.saveAndClose();
    return pasta.createFile(copia.getAs(MimeType.PDF).setName(nomeArq));
  } finally {
    try { copia.setTrashed(true); } catch (e) { console.error(e); }
  }
}

// QR code da página de verificação (PNG). Gerado pelo serviço público QuickChart.
// Falhou? Devolve null e o certificado sai com o código escrito (a verificação continua funcionando).
function qrCode_(texto) {
  try {
    const resp = UrlFetchApp.fetch('https://quickchart.io/qr?size=400&margin=1&ecLevel=M&format=png&text=' + encodeURIComponent(texto), { muteHttpExceptions: true });
    if (resp.getResponseCode() !== 200) throw new Error('HTTP ' + resp.getResponseCode());
    return resp.getBlob().setName('qr.png');
  } catch (e) {
    console.error('QR code indisponível: ' + e);
    return null;
  }
}

function codigoFormatado_(codigo) {
  return codigo ? String(codigo).replace(/(.{4})(?=.)/g, '$1-') : '';
}

// SHA-256 do PDF no banco (o painel confere se um certificado recebido é idêntico ao original).
// Sem o SQL 11 no banco: só registra no log e segue (o certificado não depende disso).
function registrarHash_(participanteId, arquivoPdf) {
  try {
    const bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, arquivoPdf.getBlob().getBytes());
    const hex = bytes.map(function (b) { return ('0' + (b & 0xff).toString(16)).slice(-2); }).join('');
    rpc_('cert_registrar_hash', { p_participante: participanteId, p_sha: hex });
  } catch (e) {
    console.error('Hash do certificado não registrado: ' + e);
  }
}

// Todas as caixas cujo texto é exatamente `texto` (inclusive dentro de grupos).
function acharFormas_(apres, texto) {
  const achadas = [];
  function procurar(elementos) {
    elementos.forEach(function (el) {
      const tipo = el.getPageElementType();
      if (tipo === SlidesApp.PageElementType.SHAPE) {
        if (el.asShape().getText().asString().trim() === texto) achadas.push(el.asShape());
      } else if (tipo === SlidesApp.PageElementType.GROUP) {
        procurar(el.asGroup().getChildren());
      }
    });
  }
  apres.getSlides().forEach(function (sl) { procurar(sl.getPageElements()); });
  return achadas;
}

const MESES_ = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
function dataExtenso_(iso) {
  const p = String(iso).slice(0, 10).split('-');
  return Number(p[2]) + ' de ' + MESES_[Number(p[1]) - 1] + ' de ' + p[0];
}

function enviarEmail_(c, pastaCert, dataBR) {
  const anexos = [];
  if (c.drive_pdf_url) {
    try { anexos.push(DriveApp.getFileById(idDaUrl_(c.drive_pdf_url)).getBlob()); } catch (e) { console.error(e); }
  }
  const certs = [];
  const it = pastaCert.getFiles();
  while (it.hasNext()) {
    const f = it.next();
    if (!f.isTrashed() && f.getName().indexOf('Certificado - ') === 0 && f.getMimeType() === MimeType.PDF) certs.push(f);
  }
  certs.sort(function (a, b) { return a.getName().localeCompare(b.getName()); });
  certs.forEach(function (f) { anexos.push(f.getBlob()); });

  // Divide em vários e-mails se os anexos passarem do limite
  const partes = [];
  let atual = [], tamanho = 0;
  anexos.forEach(function (b) {
    const t = b.getBytes().length;
    if (atual.length && tamanho + t > LIMITE_ANEXOS_BYTES) { partes.push(atual); atual = []; tamanho = 0; }
    atual.push(b);
    tamanho += t;
  });
  if (atual.length) partes.push(atual);
  if (!partes.length) partes.push([]); // sem anexos (ex.: ninguém aprovado e lista indisponível): avisa mesmo assim

  // e-mail_cliente pode ter vários endereços: "a@cliente.com.br, b@cliente.com.br"
  const lista = String(c.email_cliente || '').split(/[\s,;]+/).filter(function (e) { return e; });
  const para = lista.length ? lista.join(', ') : EMAIL_COPIA;
  const copia = lista.length && lista.indexOf(EMAIL_COPIA.toLowerCase()) === -1 ? EMAIL_COPIA : '';
  const destinatarios = partes.length * ((lista.length || 1) + (copia ? 1 : 0));
  if (MailApp.getRemainingDailyQuota() < destinatarios) {
    throw new Error('Cota diária de e-mails do Google esgotada. O envio será tentado de novo mais tarde.');
  }

  const n = c.participantes.length;
  const local = (c.local ? c.local + ' — ' : '') + c.cidade + ' - ' + c.uf;
  const temQr = c.participantes.some(function (p) { return p.codigo; });
  const VERIF = 'Cada certificado tem um QR code (e um código) para conferir a autenticidade e a validade em ' +
    URL_VERIFICACAO.replace(/^https:\/\//, '').replace(/\/?\?v=$/, '') + '.';
  const validade = somarAnos_(c.data, ANOS_VALIDADE);
  const nomes = c.participantes.map(function (p, k) { return (k + 1) + '. ' + p.nome; });
  // Não aprovados na avaliação: assinam a lista de presença, mas não recebem certificado
  const reprovados = (c.reprovados || []).map(function (nome, k) { return (k + 1) + '. ' + nome; });
  const txtCert = n ? 'Operadores certificados (' + n + '):\n' + nomes.join('\n') : 'Nenhum operador foi aprovado nesta turma.';
  const txtRepr = reprovados.length
    ? 'Não aprovados na avaliação, sem certificado (' + reprovados.length + '):\n' + reprovados.join('\n') + '\n\n' : '';
  const htmlCert = n
    ? '<p style="margin-bottom:4px"><b>Operadores certificados (' + n + '):</b></p><p style="margin-top:0">' + nomes.map(escapar_).join('<br>') + '</p>'
    : '<p><b>Nenhum operador foi aprovado nesta turma.</b></p>';
  const htmlRepr = reprovados.length
    ? '<p style="margin-bottom:4px"><b>Não aprovados na avaliação, sem certificado (' + reprovados.length + '):</b></p><p style="margin-top:0">' + reprovados.map(escapar_).join('<br>') + '</p>'
    : '';
  const AVISO = 'Esta é uma mensagem automática, enviada pelo sistema de registro de treinamentos da Kimtech. ' +
    'Em caso de dúvidas, basta responder a este e-mail.';

  partes.forEach(function (anexosParte, i) {
    const sufixo = partes.length > 1 ? ' (parte ' + (i + 1) + ' de ' + partes.length + ')' : '';
    const avisoPartes = partes.length > 1
      ? 'Por causa do tamanho dos arquivos, o envio foi dividido em ' + partes.length + ' e-mails. Este é o ' + (i + 1) + 'º.'
      : '';

    const texto =
      'Prezados,\n\n' +
      'Seguem em anexo a lista de presença e os certificados do Treinamento para Operadores de Plataforma ' +
      'Elevatória Móvel de Trabalho (PEMT) ministrado pela Kimtech.\n\n' +
      'Cliente: ' + c.cliente + '\nData: ' + dataBR + '\nLocal: ' + local + '\n' +
      'Validade dos certificados: até ' + validade + '\n\n' +
      txtCert + '\n\n' + txtRepr +
      (temQr && n ? VERIF + '\n\n' : '') +
      (avisoPartes ? avisoPartes + '\n\n' : '') +
      'Atenciosamente,\nKimtech\n\n' +
      '---\n' + AVISO;

    const linha = function (r, v) {
      return '<tr><td style="padding:2px 12px 2px 0;color:#5e5e5e">' + r + '</td><td style="padding:2px 0"><b>' + escapar_(v) + '</b></td></tr>';
    };
    const html =
      '<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#151515;max-width:640px">' +
      '<p>Prezados,</p>' +
      '<p>Seguem em anexo a lista de presença e os certificados do <b>Treinamento para Operadores de Plataforma ' +
      'Elevatória Móvel de Trabalho (PEMT)</b> ministrado pela Kimtech.</p>' +
      '<table style="border-collapse:collapse;margin:8px 0 12px">' +
      linha('Cliente', c.cliente) + linha('Data', dataBR) + linha('Local', local) +
      linha('Validade dos certificados', 'até ' + validade) +
      '</table>' +
      htmlCert + htmlRepr +
      (temQr && n ? '<p style="color:#3a3f47">' + escapar_(VERIF) + '</p>' : '') +
      (avisoPartes ? '<p>' + escapar_(avisoPartes) + '</p>' : '') +
      '<p>Atenciosamente,<br><b>Kimtech</b></p>' +
      '<hr style="border:0;border-top:1px solid #d0d0d0;margin:20px 0 8px">' +
      '<p style="font-size:12px;color:#5e5e5e">' + escapar_(AVISO) + '</p>' +
      '</div>';

    const opcoes = {
      to: para,
      subject: 'Certificados do treinamento PEMT - ' + c.cliente + ' - ' + dataBR + sufixo,
      body: texto,          // versão em texto simples (ajuda os filtros anti-spam)
      htmlBody: html,
      attachments: anexosParte,
      name: 'Kimtech Treinamentos',
      replyTo: EMAIL_COPIA  // respostas do cliente vão para a caixa da Kimtech
    };
    if (copia) opcoes.cc = copia;
    MailApp.sendEmail(opcoes);
  });
}

// Gera um certificado de exemplo (sem e-mail) na pasta raiz, para conferir o modelo.
// Também serve para autorizar o acesso ao Slides e ao envio de e-mail.
function testarCertificado() {
  const raiz = DriveApp.getFolderById(PropertiesService.getScriptProperties().getProperty('ROOT_ID') || PASTA_RAIZ_ID);
  const assinatura = Utilities.newBlob(Utilities.base64Decode(ASSINATURA_TESTE_B64), 'image/png', 'assinatura.png');
  const hoje = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd');
  const campos = {
    NOME: 'PEDRO HENRIQUE MAGALHÃES DE ALBUQUERQUE CAVALCANTE NETO', CPF: '529.982.247-25',
    MARCA: 'GENIE / JLG / SKYJACK', MODELO: '3219 / GS-1930 / E450AJ',
    VALIDADE: somarAnos_(hoje, ANOS_VALIDADE), CIDADE: 'FORTALEZA - CE', LOCAL: 'Pátio da obra — FORTALEZA/CE',
    DATA: hoje.split('-').reverse().join('/'), DATA_EXTENSO: dataExtenso_(hoje), INSTRUTOR: 'JOAQUIM LUIZ DE OLIVEIRA NETO',
    CLIENTE: 'CLIENTE DE TESTE', EMITIDO_EM: hoje.split('-').reverse().join('/'),
    CODIGO: '3F9A-12BC-7E04', LINK_VERIFICACAO: URL_VERIFICACAO + '3F9A12BC7E04'
  };
  const pdf = gerarCertificadoPdf_(campos, assinatura, raiz, 'TESTE - Certificado de exemplo.pdf', qrCode_(URL_VERIFICACAO + '3F9A12BC7E04'));
  Logger.log('Certificado de exemplo: ' + pdf.getUrl());
  Logger.log('Cota de e-mail restante hoje: ' + MailApp.getRemainingDailyQuota() + ' destinatário(s).');
}

function somarAnos_(iso, anos) {
  const p = String(iso).split('-').map(Number);
  const ano = p[0] + anos, mes = p[1];
  const ultimoDia = new Date(ano, mes, 0).getDate(); // 29/02 em ano não bissexto vira 28/02
  const dia = Math.min(p[2], ultimoDia);
  return pad2_(dia) + '/' + pad2_(mes) + '/' + ano;
}

function idDaUrl_(url) {
  const m = /\/folders\/([-\w]+)/.exec(url) || /\/d\/([-\w]+)/.exec(url) || /[?&]id=([-\w]+)/.exec(url);
  if (!m) throw new Error('Não foi possível ler o ID do Drive em: ' + url);
  return m[1];
}

function apagarPorNome_(pasta, nome) {
  const it = pasta.getFilesByName(nome);
  while (it.hasNext()) it.next().setTrashed(true);
}

function escapar_(s) {
  return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; });
}

const ASSINATURA_TESTE_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAlgAAADhAQAAAAA8R/blAAAFBElEQVR42u1bsY7dRBS9M+vkDSQiRkEiBWKN+IGUKRBxQUGRj0hJmQ4KpJ2HkGgo9geQ3ifsF6AJothySxokJ0qxpYNe4azsGQr72Z7ruZ67y0KBxs0+jz3H9849c+Z4rBUObu2QkLASVsJKWAkrYSWshJWwElbCSlgJK2ElrISVsBJWwkpYCSth/R+xCtZdgrPn7t5rbi0uC29uDattf7k1rIY5+G55fPoUNRgBJy5+BOLqXl9EIzgtuDn+hc7NCWp49+1rHlYLAZ4YfwCvnOaOvfJPtyW6XnPr2AC0keGqcKArcVm/1LKAaiXjFawavnH5elzb6nHFi6v8CPZelFn+6NIPNA/NKhkajB9w03248sHV15bFe1O5Sswbmgf2iUf85oFrgMV78yFqOAfxO+zmlc4hY/L+A8g9tpZ5SBs1B0ssuAogPXrWADLAiwCWBtiY2VMdFCDOvOqUIJ7ffO145o2oBjitOFgSAAovgxLpoQYAlTOw3HJCaXSfGOYkL8d8LoebXolmtAcIkSKAlWGJx1W1WXgRkGGNUJ42HtKaN0hWXAoA7rYrMtQo7pq21ME82kBhnecopWbkwYH2BRerDCirT5WqBADRcsariDVUXA/gYJHSLNweS7P9RBlKaY4ubu5NjF4KSWhECc3xUnqJB63vc6KjWHaDB+w3Yk3c/bfeV6GUXIa4PpSlrG8eV+ULScBbS2o6/hjD/oTNibzDqddRFyujqmAVMouW6knFpfBamk1OUBHiJInIs3gxOn4dDb7R+NURUEax+lrLcdharqwusYZyiapauAxUP11RWJWvq9NK1FBiWZJxlRizRl3HMA4XnlBY72pfnaZCHi68GPWhJFy+JMvXEEk7HdOJjBTgZdKaouDgW9vN8OPgeu2hwUyGt79z0YXyvlNDi5LOYkvHmKMkX4EE2YXaB3B3erBucwDNhh9y0IXuXl+N7mHtd1k8RABOxeLHt5R3WXDCEne+He/suMkvTeDP/Z+LjJzalsLSePbtF2HoyAaDxJ4IC4rBJvAUeYGVuT0uVU/DE8DpgnLvEj2lBq7yEQZ8bVtq+6s/7S12kKG4DKFwJR2IJrByvNIXGj0sX4DvqLgq3qDMyFzUEa5q+k2rf5rS1MuNRH7BRAP7eEo6Ftd0p0HqqTDtFVXHrAlOWLsS4d325h6zRkQUVFy9sL7V822JUCI1269eTOfqClEg23O9r4h7JYvngaXispgSDk1teQdTWq+PvVrO+vG4Yvv7fq/yMboyo5PQwbejYFwFAGynJEXfa6ZFz/X6VsaEVdYskglajqTveiW2bHVk7oexihYHbeB6h1yZehcoj9zgwr8gsHKHiJDvAwrpRV7sCKx7L/WqKgwcy+hXogkrO8a0tQE6XSp6ufN5v1douXPbOXgFrpj3Vy2JZXwGHJ0EUlz7vCP9iBcvfKtamd1fybHydidLjWZ4DY880h2dBX20c67+fPTMg4M+Hs3z4KAtHDG/nfypfaYXlzjpL+ELHu8V7AQe6XP/3pa/P9H5ZModmMKTiD/4WG8kfufWeBEqr7VvMh0beOX31ZEJNitTBugNx6BPBXtY/Ra2ilWjhhYM93va+3iRVqhBsrVQ5nAWE/vPVq866gQAuuzY18KsZXMCG5ej74trCf588Laxr5U/8b9lRs3Yd3zef/XP9gtF+p+yhJWwElbCSlgJK2ElrISVsBLWv4z1N4/MEXPpGZA7AAAAAElFTkSuQmCC';

/* ------------------------------------------------------------------ */
/* Utilitários                                                          */
/* ------------------------------------------------------------------ */

function subpasta_(pai, nome) {
  const it = pai.getFoldersByName(nome);
  return it.hasNext() ? it.next() : pai.createFolder(nome);
}

// "ACME", "acme" e "Acmé" caem na mesma pasta de cliente.
function subpastaSemDiferencaDeCaixa_(pai, nome) {
  const alvo = norm_(nome);
  const it = pai.getFolders();
  while (it.hasNext()) {
    const f = it.next();
    if (norm_(f.getName()) === alvo) return f;
  }
  return pai.createFolder(nome);
}

function norm_(s) {
  return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

function limparNome_(s) {
  return String(s == null ? '' : s).replace(/[\\\/:*?"<>|#%]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'sem nome';
}

function pad2_(n) {
  return n < 10 ? '0' + n : String(n);
}