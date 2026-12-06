// Rojas Investment Group · atualizador de dados
// Roda no GitHub Actions (Node 20+) e grava dados.json na raiz do repositório.
// O token da brapi fica em segredo: variável de ambiente BRAPI_TOKEN.
 
import { readFile, writeFile } from 'node:fs/promises';
 
const TOKEN = process.env.BRAPI_TOKEN || '';
const FORCAR = process.env.FORCAR === '1';
const ARQUIVO = 'dados.json';
 
const ACOES = ['PETR4', 'VALE3', 'ITUB4', 'BBDC4', 'BBAS3', 'WEGE3', 'MGLU3', 'ABEV3'];
// Aba "Onde investir > Desempenho em 12 meses"
const DESEMPENHO = ['BOVA11', 'IVVB11', 'HGLG11', 'KNRI11', 'PETR4', 'VALE3', 'ITUB4'];
 
// Mesmos feeds que a página já usava nas abas da tela inicial.
const FEEDS = {
  Mercados: 'https://www.infomoney.com.br/mercados/feed/',
  Economia: 'https://www.infomoney.com.br/economia/feed/',
  'Negócios': 'https://www.infomoney.com.br/negocios/feed/',
};
const MAX_NOTICIAS = 12;
 
const get = (url, opts = {}) => fetch(url, { signal: AbortSignal.timeout(20000), ...opts });
const pausa = (ms) => new Promise((r) => setTimeout(r, ms));
const headersBrapi = TOKEN ? { Authorization: `Bearer ${TOKEN}` } : {};
 
// Pregão aproximado: segunda a sexta, 9h30 às 18h30 (horário de Brasília).
// Fora disso as cotações não mudam, então poupamos a cota da brapi e só atualizamos as notícias.
function pregaoAberto() {
  const partes = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Sao_Paulo', weekday: 'short', hour: 'numeric', minute: 'numeric', hour12: false,
  }).formatToParts(new Date());
  const g = (t) => partes.find((p) => p.type === t).value;
  const minutos = (Number(g('hour')) % 24) * 60 + Number(g('minute'));
  return !['Sat', 'Sun'].includes(g('weekday')) && minutos >= 9 * 60 + 30 && minutos <= 18 * 60 + 30;
}
 
async function brapi(caminho) {
  const r = await get(`https://brapi.dev/api/quote/${caminho}`, { headers: headersBrapi });
  if (!r.ok) throw new Error(`brapi ${caminho}: HTTP ${r.status}`);
  const q = (await r.json()).results?.[0];
  if (!q || typeof q.regularMarketPrice !== 'number') throw new Error(`brapi ${caminho}: resposta sem preço`);
  return q;
}
 
async function cotacao(simbolo) {
  const q = await brapi(encodeURIComponent(simbolo));
  return { symbol: simbolo, preco: q.regularMarketPrice, variacao: q.regularMarketChangePercent ?? 0 };
}
 
async function desempenho12m(simbolo) {
  const q = await brapi(`${simbolo}?range=1y&interval=1mo`);
  const primeiro = q.historicalDataPrice?.[0]?.close;
  return {
    preco: q.regularMarketPrice,
    var12m: primeiro ? (q.regularMarketPrice / primeiro - 1) * 100 : null,
  };
}
 
const decodificar = (s) =>
  s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .trim();
 
const tag = (bloco, nome) => {
  const m = bloco.match(new RegExp(`<${nome}[^>]*>([\\s\\S]*?)</${nome}>`, 'i'));
  return m ? decodificar(m[1]) : '';
};
 
async function noticias(aba) {
  const r = await get(FEEDS[aba], { headers: { 'User-Agent': 'RojasInvestmentBot/1.0' } });
  if (!r.ok) throw new Error(`RSS ${aba}: HTTP ${r.status}`);
  const xml = await r.text();
  const itens = xml.match(/<item[\s>][\s\S]*?<\/item>/gi) || [];
  const lista = itens
    .map((it) => {
      const data = new Date(tag(it, 'pubDate'));
      return {
        titulo: tag(it, 'title'),
        descricao: tag(it, 'description').slice(0, 220),
        link: tag(it, 'link'),
        data: isNaN(data) ? null : data.toISOString(),
      };
    })
    .filter((n) => n.titulo && /^https?:\/\//.test(n.link))
    .slice(0, MAX_NOTICIAS);
  if (!lista.length) throw new Error(`RSS ${aba}: nenhum item`);
  return lista;
}
 
async function lerAnterior() {
  try {
    return JSON.parse(await readFile(ARQUIVO, 'utf8'));
  } catch {
    return {};
  }
}
 
const anterior = await lerAnterior();
const dados = {
  atualizadoEm: new Date().toISOString(),
  cotacoesEm: anterior.cotacoesEm ?? null,
  ibov: anterior.ibov ?? null,
  acoes: anterior.acoes ?? [],
  desempenho: anterior.desempenho ?? null,
  desempenhoEm: anterior.desempenhoEm ?? null,
  noticias: anterior.noticias ?? {},
};
let sucessos = 0;
 
if (!TOKEN) console.warn('Aviso: BRAPI_TOKEN não definido; a brapi provavelmente recusará as consultas.');
 
// 1) Ibovespa e ações: apenas com o pregão aberto (ou execução manual / primeira execução)
if (FORCAR || !anterior.ibov || pregaoAberto()) {
  let ok = 0;
  try {
    const i = await cotacao('^BVSP');
    dados.ibov = { preco: i.preco, variacao: i.variacao };
    ok++;
  } catch (e) {
    console.error(String(e));
  }
  const acoes = [];
  for (const t of ACOES) {
    try {
      acoes.push(await cotacao(t));
      ok++;
    } catch (e) {
      console.error(String(e));
      const velho = (anterior.acoes ?? []).find((a) => a.symbol === t);
      if (velho) acoes.push(velho);
    }
    await pausa(300);
  }
  if (acoes.length) dados.acoes = acoes;
  if (ok) {
    dados.cotacoesEm = new Date().toISOString();
    sucessos += ok;
  }
} else {
  console.log('Pregão fechado: cotações mantidas, apenas notícias serão atualizadas.');
}
 
// 2) Desempenho em 12 meses: no máximo uma vez a cada 20 horas
const idadeDes = anterior.desempenhoEm ? Date.now() - Date.parse(anterior.desempenhoEm) : Infinity;
if (FORCAR || !anterior.desempenho || idadeDes > 20 * 3600 * 1000) {
  const des = { ...(anterior.desempenho ?? {}) };
  let ok = 0;
  for (const t of DESEMPENHO) {
    try {
      des[t] = await desempenho12m(t);
      ok++;
    } catch (e) {
      console.error(String(e));
    }
    await pausa(300);
  }
  if (ok) {
    dados.desempenho = des;
    dados.desempenhoEm = new Date().toISOString();
    sucessos += ok;
  }
}
 
// 3) Notícias
for (const aba of Object.keys(FEEDS)) {
  try {
    dados.noticias[aba] = await noticias(aba);
    sucessos++;
  } catch (e) {
    console.error(String(e));
  }
}
 
if (!sucessos) {
  console.error('Nenhuma fonte respondeu; dados.json não foi alterado.');
  process.exit(1);
}
 
await writeFile(ARQUIVO, JSON.stringify(dados, null, 2) + '\n');
console.log(`dados.json atualizado (${sucessos} consultas bem-sucedidas).`);
 
