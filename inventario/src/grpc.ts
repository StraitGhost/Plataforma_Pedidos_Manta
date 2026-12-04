import path from "node:path"
import * as grpc from "@grpc/grpc-js"
import * as protoLoader from "@grpc/proto-loader"

const GRPC_PORT = Number(process.env.GRPC_PORT??50051);

const definicion = protoLoader.loadSync(path.join(__dirname, "../proto/inventario.proto"), {
    keepCase: true, //se van a usar los mismos campos del contrato
    defaults: true, //si un campo llega o no tiene valor, por defecto 0
});

const paquete = grpc.loadPackageDefinition(definicion) as any;

interface SolicitudStock{
    sku: string;
}
interface Stock{
    sku: string;
    disponible: number;
}

interface SolicitudReserva{
    sku: string;
    cantidad: number;
    clave?: string;
}

interface Reserva{
    sku: string;
    reservado: number;
    restante: number;
    clave?: string;
}

interface ReservaHecha{
    sku: string;
    cantidad: number;
    reserva: Reserva;
}

type ResultadoReserva =
    | { ok: true; reserva: Reserva }
    | { ok: false; codigo: grpc.status; detalles: string };

interface ReservaPendiente{
    sku: string;
    cantidad: number;
    promesa: Promise<ResultadoReserva>;
    resolver: (resultado: ResultadoReserva) => void;
}

const esperar = (ms:number) => new Promise <void>((r)=> setTimeout(r,ms));

export const caos = {lentas: 0};
const reservasHechas = new Map <string, ReservaHecha>();
const reservasPendientes = new Map <string, ReservaPendiente>();

function responderIdempotente(
    clave: string,
    sku: string,
    cantidad: number,
    hecha: ReservaHecha,
    callback: grpc.sendUnaryData<Reserva>
){
    if (hecha.sku === sku && hecha.cantidad === cantidad){
        console.log("[idempotencia] clave " + clave + " repetida con los mismos datos: se devuelve la reserva original");
        callback(null, hecha.reserva);
        return;
    }
    const detalles = "clave " + clave + " ya usada con otros datos (sku=" + hecha.sku + ", cantidad=" + hecha.cantidad + ")";
    console.warn("[idempotencia] ALREADY_EXISTS " + detalles);
    callback({ code: grpc.status.ALREADY_EXISTS, details: detalles }, null);
}

export function iniciarGrpc(stock: Map<string, number>, retardoMs: number){
    async function consultarStock(
        call: grpc.ServerUnaryCall<SolicitudStock, Stock>, 
        callback: grpc.sendUnaryData<Stock>
    ){
        if(retardoMs>0) await esperar(retardoMs);

        const sku = call.request.sku;
        const disponible = stock.get(sku);
        if(disponible===undefined){
            callback({code:grpc.status.NOT_FOUND, details: "sku no encontrado "+sku}, null);
            return;
        }
        callback(null, {sku, disponible});
    }

    async function reservar(
        call: grpc.ServerUnaryCall<SolicitudReserva, Reserva>,
        callback: grpc.sendUnaryData<Reserva>
    ){
        const { sku } = call.request;
        const cantidad = Number(call.request.cantidad);
        const clave = typeof call.request.clave === "string" ? call.request.clave.trim() : "";

        let pendientePropia: ReservaPendiente | undefined;
        let esperarAjena: Promise<ResultadoReserva> | undefined;

        // La clave se registra como "en proceso" antes de la demora. Así dos
        // intentos simultáneos con la misma clave no descuentan dos veces.
        if (clave) {
            const hecha = reservasHechas.get(clave);
            if (hecha) {
                responderIdempotente(clave, sku, cantidad, hecha, callback);
                return;
            }

            const pendiente = reservasPendientes.get(clave);
            if (pendiente) {
                if (pendiente.sku !== sku || pendiente.cantidad !== cantidad) {
                    const detalles = "clave " + clave + " ya usada con otros datos (sku=" + pendiente.sku + ", cantidad=" + pendiente.cantidad + ")";
                    console.warn("[idempotencia] ALREADY_EXISTS " + detalles);
                    callback({ code: grpc.status.ALREADY_EXISTS, details: detalles }, null);
                    return;
                }
                esperarAjena = pendiente.promesa;
            } else {
                let resolver!: (resultado: ResultadoReserva) => void;
                const promesa = new Promise<ResultadoReserva>((resolverPromesa) => {
                    resolver = resolverPromesa;
                });
                pendientePropia = { sku, cantidad, promesa, resolver };
                reservasPendientes.set(clave, pendientePropia);
            }
        }

        // Cada intento consume su propio caos y espera su demora, incluso si
        // pertenece a una clave que ya está en proceso.
        let demora = retardoMs;
        if (caos.lentas > 0){
            caos.lentas --;
            demora = 3000;
            console.log("[caos] esta reserva tarda 3 s");
        }
        if (demora > 0) await esperar(demora);

        if (esperarAjena) {
            const resultado = await esperarAjena;
            if (!resultado.ok) {
                callback({ code: resultado.codigo, details: resultado.detalles }, null);
                return;
            }
            console.log("[idempotencia] clave " + clave + " termino: se devuelve la reserva del primer intento");
            callback(null, resultado.reserva);
            return;
        }

        function finalizar(resultado: ResultadoReserva){
            if (clave && pendientePropia) {
                reservasPendientes.delete(clave);
                if (resultado.ok) {
                    reservasHechas.set(clave, { sku, cantidad, reserva: resultado.reserva });
                }
                pendientePropia.resolver(resultado);
            }
        }

        if (!Number.isInteger(cantidad) || cantidad <= 0) {
            const detalles = "La cantidad debe ser un entero mayor que 0";
            finalizar({ ok: false, codigo: grpc.status.INVALID_ARGUMENT, detalles });
            callback({ code: grpc.status.INVALID_ARGUMENT, details: detalles }, null);
            return;
        }

        const disponibleActual = stock.get(sku);
        if (disponibleActual === undefined) {
            const detalles = "SKU no encontrado: " + sku;
            finalizar({ ok: false, codigo: grpc.status.NOT_FOUND, detalles });
            callback({ code: grpc.status.NOT_FOUND, details: detalles }, null);
            return;
        }

        if (disponibleActual < cantidad) {
            const detalles = "Stock insuficiente";
            finalizar({ ok: false, codigo: grpc.status.FAILED_PRECONDITION, detalles });
            callback({ code: grpc.status.FAILED_PRECONDITION, details: detalles }, null);
            return;
        }

        const restante = disponibleActual - cantidad;
        stock.set(sku, restante);
        const reserva: Reserva = { sku, reservado: cantidad, restante, clave };
        finalizar({ ok: true, reserva });
        console.log("[inventario] reservadas " + cantidad + " de " + sku + ": quedan " + restante + " (clave " + (clave || "sin clave") + ")");
        callback(null, reserva);
    }

    const servidor = new grpc.Server();
    servidor.addService(paquete.inventario.Inventario.service,{
        ConsultarStock: consultarStock,
        Reservar: reservar,
    });
    servidor.bindAsync(`0.0.0.0:${GRPC_PORT}`, grpc.ServerCredentials.createInsecure(), (err)=>{
        if(err) throw err;
        console.log("GRPC de inventario escuchando en el puerto:"+ GRPC_PORT);
    });
}
