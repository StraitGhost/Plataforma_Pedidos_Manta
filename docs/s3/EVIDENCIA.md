# S3 · Idempotencia de extremo a extremo

Rama: `reintentos`

Nota: usé el apellido **ROLDAN** (tomado de la identidad de Git del equipo). Por eso el SKU es
`ROLDAN-USB` y las claves son `roldan-001`, `roldan-002` y `roldan-docker-001`. Si el apellido
real es otro, solo hay que cambiar el SKU y las claves en la colección de Postman.

## Qué cambió

- `POST /pedidos` lee `Idempotency-Key`. Si no llega o llega vacío, genera un UUID como antes.
- La misma clave se envía a `Reservar` por gRPC.
- Pedidos guarda `clave -> pedido` y un conjunto de claves en proceso.
  - Misma clave + mismo `sku` + misma `cantidad`: `201` con el mismo pedido y
    `Idempotent-Replayed: true`, sin llamar a Inventario.
  - Misma clave + otros datos: `422`.
  - Misma clave mientras la primera petición sigue en proceso: `409` sin llamar a Inventario.
- Inventario también es idempotente:
  - Misma clave + mismos datos: devuelve la reserva original.
  - Misma clave + otros datos: `ALREADY_EXISTS` (gRPC 6), que Pedidos traduce a `422`.
  - Una clave queda marcada como pendiente antes de la demora, de modo que los reintentos
    simultáneos esperan la misma reserva y no descuentan dos veces.
- Se agregó `ROLDAN-USB` con 25 unidades al stock.
- Docker Compose usa `INVENTARIO_GRPC=inventario:50051`, publica el puerto `50051` y cada
  imagen contiene su `/app/proto/inventario.proto`.

## Cómo reproducir en local

```powershell
# Terminal 1
cd inventario
npm run build
node dist/index.js

# Terminal 2
cd pedidos
npm run build
node dist/index.js

# Terminal 3 (servicios recién reiniciados)
node docs/s3/ejecutar-evidencia.mjs
```

También está la colección `docs/s3/postman_collection.json` lista para importar en Postman.
Para el 4.6 hay que abrir las dos peticiones de `clave2` en dos pestañas y enviarlas casi al
mismo tiempo.

## 4.1 · lentas=3, cantidad 5, clave roldan-001

```text
POST /caos?lentas=3 -> 200 {"lentas":3}

HTTP 504 | Idempotent-Replayed: (ausente) | 3463 ms
{"error":"DEADLINE_EXCEEDED","motivo":"Deadline exceeded after 1.006s,metadata filters: 0.001s,remote_addr=127.0.0.1:50051","clave":"roldan-001","duracionMS":3433}
```

Los tres intentos agotan su plazo. Inventario termina reservando 5 unidades después del
tiempo de espera, por eso queda stock `20` sin pedido todavía (5 unidades fantasma).

## 4.2 · misma clave, cantidad 7: lo decide Inventario

```text
HTTP 422 | 10 ms
{"error":"ALREADY_EXISTS","motivo":"clave roldan-001 ya usada con otros datos (sku=ROLDAN-USB, cantidad=5)","clave":"roldan-001","duracionMS":4}
```

En la terminal de Pedidos aparece:

```text
[pedidos] clave=roldan-001 ALREADY_EXISTS: clave roldan-001 ya usada con otros datos (sku=ROLDAN-USB, cantidad=5)
```

## 4.3 · misma clave, cantidad original 5

```text
HTTP 201 | 20 ms
{"id":"b2012e0b-9abc-4e0c-b8e0-a6d18dad2ef0","sku":"ROLDAN-USB","cantidad":5,"creadoEn":"2026-12-04T19:02:46.675Z","clave":"roldan-001"}
```

Inventario devuelve la reserva que ya existía; no vuelve a descontar stock.

## 4.4 · otra vez lo mismo

```text
HTTP 201 | Idempotent-Replayed: true | 5 ms
{"id":"b2012e0b-9abc-4e0c-b8e0-a6d18dad2ef0","sku":"ROLDAN-USB","cantidad":5,"creadoEn":"2026-12-04T19:02:46.675Z","clave":"roldan-001"}
```

Es el mismo `id`, misma fecha y mismo pedido. Esta vez responde Pedidos y no se llama a
Inventario.

## 4.5 · misma clave, cantidad 7: ahora lo decide Pedidos

```text
HTTP 422 | 3 ms
{"error":"IDEMPOTENCY_CONFLICT","motivo":"la clave ya fue usada con sku=ROLDAN-USB y cantidad=5","clave":"roldan-001"}
```

## 4.6 · doble clic con lentas=1 y clave roldan-002

Dos envíos simultáneos de cantidad 1:

```text
Primer envío:  HTTP 201 | 3021 ms
{"id":"fda88f68-058c-40be-bda3-8663aad9b81a","sku":"ROLDAN-USB","cantidad":1,"creadoEn":"2026-12-04T19:02:49.710Z","clave":"roldan-002"}

Segundo envío: HTTP 409 | 5 ms
{"error":"IDEMPOTENCY_IN_PROGRESS","motivo":"ya hay un pedido en proceso con esta clave; espere la respuesta original","clave":"roldan-002"}
```

El segundo envío no llama a Inventario. El primero hace sus reintentos y termina en `201`.
En los logs de Inventario solo hay una línea de reserva para `roldan-002`.

## 4.7 · Hoja de cuadre

```text
SKU: ROLDAN-USB
Stock inicial: 25
Stock actual: 19
Unidades en pedidos de ROLDAN-USB: 6  (pedido de 5 + pedido de 1)
Fantasma al final: 0
```

Durante el intervalo entre 4.1 y 4.3 hubo 5 unidades fantasma (stock 20, pedidos 0).
El reenvío de 4.3 con la misma clave las convirtió en el pedido legítimo de 5, por eso el
cuadre final cierra en cero.

## 4.8 · Terminales de la secuencia

Transcripciones completas:

- `docs/s3/terminal-local-inventario.txt`
- `docs/s3/terminal-local-pedidos.txt`
- `docs/s3/respuestas-local.txt`

Líneas clave:

```text
# Inventario
[caos] esta reserva tarda 3 s
[caos] esta reserva tarda 3 s
[caos] esta reserva tarda 3 s
[inventario] reservadas 5 de ROLDAN-USB: quedan 20 (clave roldan-001)
[idempotencia] clave roldan-001 repetida con los mismos datos: se devuelve la reserva original
[caos] esta reserva tarda 3 s
[idempotencia] clave roldan-001 termino: se devuelve la reserva del primer intento
[idempotencia] clave roldan-001 termino: se devuelve la reserva del primer intento
[inventario] reservadas 1 de ROLDAN-USB: quedan 19 (clave roldan-002)
[idempotencia] clave roldan-002 termino: se devuelve la reserva del primer intento
[idempotencia] clave roldan-002 termino: se devuelve la reserva del primer intento
[idempotencia] ALREADY_EXISTS clave roldan-001 ya usada con otros datos (sku=ROLDAN-USB, cantidad=5)

# Pedidos
[pedidos] intento 1 de Reservar : DEADLINE_EXCEEDED; reintento en 137 ms
[pedidos] intento 2 de Reservar : DEADLINE_EXCEEDED; reintento en 250 ms
[pedidos] clave=roldan-001 DEADLINE_EXCEEDED: Deadline exceeded after 1.006s...
[pedidos] clave=roldan-001 ALREADY_EXISTS: clave roldan-001 ya usada con otros datos (sku=ROLDAN-USB, cantidad=5)
[idempotencia] clave roldan-001 con otros datos: sku=ROLDAN-USB cantidad=7
[idempotencia] clave roldan-002 todavia en proceso: 409
[pedidos] intento 1 de Reservar : DEADLINE_EXCEEDED; reintento en 174 ms
[pedidos] intento 2 de Reservar : DEADLINE_EXCEEDED; reintento en 262 ms
```

## Docker Compose

Imágenes construidas y servicios levantados con:

```powershell
docker compose build
docker compose up -d
```

Verificación dentro de las imágenes:

```text
inventario: /app/proto/inventario.proto existe, GRPC_PORT=50051
pedidos:    /app/proto/inventario.proto existe, INVENTARIO_GRPC=inventario:50051
```

### Secuencia con `docker compose pause inventario`

1. Pedido normal, para que Pedidos ya esté conectado a Inventario.
2. `docker compose pause inventario`.
3. Pedido nuevo con `roldan-docker-001`; responde `504`.
4. Se esperan 5 segundos y se ejecuta `docker compose unpause inventario`.
5. Se reenvía la misma clave y cantidad; responde `201` con la reserva original.

```text
=== stock inicial ===
{"sku":"ROLDAN-USB","disponible":25}

=== pedido normal (calienta la conexion) ===
clave=roldan-docker-normal cantidad=2
HTTP 201
{"id":"389d5cb2-24c6-463a-9348-b9fd6bf528f2","sku":"ROLDAN-USB","cantidad":2,...,"clave":"roldan-docker-normal"}

=== stock tras pedido normal ===
{"sku":"ROLDAN-USB","disponible":23}

=== pedido con clave nueva durante inventario congelado ===
clave=roldan-docker-001 cantidad=3
HTTP 504
{"error":"DEADLINE_EXCEEDED","motivo":"Deadline exceeded after 1.000s,name resolution: 0.001s,remote_addr=172.18.0.2:50051","clave":"roldan-docker-001","duracionMS":3362}

=== reenvio con la misma clave tras descongelar ===
clave=roldan-docker-001 cantidad=3
HTTP 201
{"id":"cd56e2ff-e4d6-437a-8a51-d45e2076610f","sku":"ROLDAN-USB","cantidad":3,...,"clave":"roldan-docker-001"}

=== stock final ===
{"sku":"ROLDAN-USB","disponible":20}

=== docker compose logs inventario ===
inventario-1  | [inventario] reservadas 2 de ROLDAN-USB: quedan 23 (clave roldan-docker-normal)
inventario-1  | [inventario] reservadas 3 de ROLDAN-USB: quedan 20 (clave roldan-docker-001)
inventario-1  | [idempotencia] clave roldan-docker-001 termino: se devuelve la reserva del primer intento
inventario-1  | [idempotencia] clave roldan-docker-001 termino: se devuelve la reserva del primer intento
inventario-1  | [idempotencia] clave roldan-docker-001 repetida con los mismos datos: se devuelve la reserva original
```

Cuadre Docker: stock inicial 25, stock final 20, pedidos por 5 unidades (2 + 3), fantasma 0.
La transcripción completa está en `docs/s3/terminal-docker.txt`.
