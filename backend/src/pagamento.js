'use strict';
// Gateway de pagamento do aluguel de fones.
//
// Por enquanto só existe o modo TESTE: o Pix gera um código fictício e só é
// confirmado pelo botão "Simular pagamento"; o cartão é sempre aprovado.
// Quando a academia escolher o gateway (Mercado Pago, Asaas...), basta criar
// outro objeto com as mesmas funções e trocar em PAGAMENTO=<nome> no .env.
//
// Regra de segurança (PCI): o número do cartão NUNCA chega ao servidor.
// O navegador entrega o cartão direto ao gateway e recebe um token; aqui só
// guardamos esse token, a bandeira e os 4 últimos dígitos.

const crypto = require('crypto');

const teste = {
    nome: 'teste',
    teste: true,

    /** Cria a cobrança Pix. Devolve { id, copiaCola, expiraEm }. */
    async criarPix({ valorCentavos, descricao }) {
        const id = `pix_teste_${crypto.randomBytes(6).toString('hex')}`;
        const valor = (valorCentavos / 100).toFixed(2);
        const copiaCola = `00020126580014BR.GOV.BCB.PIX0136TESTE-MAISTEAM-${id}5204000053039865406${valor}5802BR5909MAIS TEAM6009SAO PAULO62070503***6304TEST`;
        return { id, copiaCola, expiraEm: new Date(Date.now() + 15 * 60 * 1000).toISOString(), descricao };
    },

    /** Cobra no cartão salvo (token do gateway). Devolve { id, aprovado, motivo? }. */
    async cobrarCartao({ token }) {
        if (!String(token || '').startsWith('tok_teste_')) return { id: null, aprovado: false, motivo: 'Cartão inválido' };
        return { id: `card_teste_${crypto.randomBytes(6).toString('hex')}`, aprovado: true };
    },
};

const GATEWAYS = { teste };
const gateway = GATEWAYS[process.env.PAGAMENTO || 'teste'] || teste;

module.exports = gateway;
