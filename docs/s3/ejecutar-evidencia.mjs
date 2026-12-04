// Ejecuta la secuencia 4.1 - 4.7 contra los servicios locales.
// Requisitos: inventario recién reiniciado con ROLDAN-USB = 25 y Pedidos conectado.
// Uso: node docs/s3/ejecutar-evidencia.mjs

const PEDIDOS = process.env.PEDIDOS_URL ?? "http://localhost:3000";
const INVENTARIO = process.env.INVENTARIO_URL ?? "http://localhost:3001";
const SKU = process.env.SKU ?? "ROLDAN-USB";
const PREFIJO = process.env.CLAVE ?? "roldan";
const CLAVE_1 = `${PREFIJO}-001`;
const CLAVE_2 = `${PREFIJO}-002`;
const STOCK_INICIAL = Number(process.env.STOCK_INICIAL ?? 25);

const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

async function pedir(clave, cantidad) {
  const headers = { "Content-Type": "application/json" };
  if (clave !== undefined) headers["Idempotency-Key"] = clave;
  const inicio = Date.now();
  const r = await fetch(`${PEDIDOS}/pedidos`, {
    method: "POST",
    headers,
    body: JSON.stringify({ sku: SKU, cantidad }),
  });
  const texto = await r.text();
  let cuerpo;
  try { cuerpo = JSON.parse(texto); } catch { cuerpo = texto; }
  return {
    status: r.status,
    replay: r.headers.get("idempotent-replayed"),
    ms: Date.now() - inicio,
    cuerpo,
  };
}

function imprimir(titulo, r) {
  console.log(`\n### ${titulo}`);
  console.log(`HTTP ${r.status} | Idempotent-Replayed: ${r.replay ?? "(ausente)"} | ${r.ms} ms`);
  console.log(JSON.stringify(r.cuerpo));
}

async function caos(lentas) {
  const r = await fetch(`${INVENTARIO}/caos?lentas=${lentas}`, { method: "POST" });
  console.log(`\n[caos] lentas=${lentas} -> ${r.status} ${await r.text()}`);
}

async function stock() {
  const r = await fetch(`${INVENTARIO}/stock/${encodeURIComponent(SKU)}`);
  return await r.json();
}

console.log(`SKU=${SKU} CLAVE_1=${CLAVE_1} CLAVE_2=${CLAVE_2}`);

await caos(3);
imprimir("4.1 lentas=3, cantidad=5, clave=" + CLAVE_1, await pedir(CLAVE_1, 5));

await esperar(500);
imprimir("4.2 misma clave, cantidad=7 (lo decide Inventario)", await pedir(CLAVE_1, 7));

imprimir("4.3 misma clave, cantidad original=5", await pedir(CLAVE_1, 5));

imprimir("4.4 otra vez lo mismo (replay de Pedidos)", await pedir(CLAVE_1, 5));

imprimir("4.5 misma clave, cantidad=7 (lo decide Pedidos)", await pedir(CLAVE_1, 7));

await caos(1);
console.log("\n### 4.6 lentas=1, dos envíos simultáneos de cantidad=1 con " + CLAVE_2);
const primero = pedir(CLAVE_2, 1);
await esperar(200);
const segundo = pedir(CLAVE_2, 1);
const [r1, r2] = await Promise.all([primero, segundo]);
imprimir("4.6 primer envío", r1);
imprimir("4.6 segundo envío", r2);

console.log("\n### 4.7 Hoja de cuadre");
const s = await stock();
const pedidos = await (await fetch(`${PEDIDOS}/pedidos`)).json();
const delSku = pedidos.filter((p) => p.sku === SKU);
const unidadesEnPedidos = delSku.reduce((total, p) => total + p.cantidad, 0);
const consumidas = STOCK_INICIAL - s.disponible;
console.log(JSON.stringify({
  sku: SKU,
  stockInicial: STOCK_INICIAL,
  stockActual: s.disponible,
  unidadesEnPedidosDeSKU: unidadesEnPedidos,
  pedidos: delSku.map((p) => ({ id: p.id, clave: p.clave, cantidad: p.cantidad })),
  fantasma: consumidas - unidadesEnPedidos,
}, null, 2));
