'use strict';
// Eventos do sistema (pagou, devolveu, estornou...) para a tela da recepção e os avisos.
// Guarda os últimos 50 em memória: a recepção pergunta "o que aconteceu desde o evento N?".

const { EventEmitter } = require('events');

const bus = new EventEmitter();
const recentes = [];
let seq = 0;

function emitir(ev) {
    const e = { ...ev, seq: ++seq, em: new Date().toISOString() };
    recentes.push(e);
    if (recentes.length > 50) recentes.shift();
    bus.emit('evento', e);
}

const desde = (n) => recentes.filter((e) => e.seq > n);
const ultimo = () => seq;

module.exports = { emitir, desde, ultimo, bus };
