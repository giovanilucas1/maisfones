# GymPulse · Aluguel de fones por QR code

A pessoa lê o QR da placa (ou o colado no fone), escolhe o fone e o plano (1 hora, semana, mês) e paga com **Pix ou cartão pelo Mercado Pago**. O aluguel libera sozinho quando o pagamento é aprovado. Quem passa do horário fica com multa de atraso em aberto e não aluga de novo até pagar.

| Parte | Endereço |
|---|---|
| App do cliente (PWA, instala sem loja) | `/` · QR de cada fone: `/?f=CODIGO` |
| Painel da academia | `/admin` |
| Recepção ao vivo (TV/tablet no balcão) | `/recepcao` |
| Saúde do servidor | `/api/health` |

## O que tem

- **Pagamento real pelo Mercado Pago:** Pix com QR e copia e cola, cartão tokenizado no celular (o número nunca passa pelo nosso servidor) e cartão salvo (depois só digita o CVV).
- **Liberação automática:** o Mercado Pago avisa o servidor (webhook com assinatura conferida). Se o aviso se perder, a tela do Pix e uma rotina de 1 em 1 minuto perguntam o status direto à API.
- **Estorno automático:** se um Pix cair depois que a reserva expirou e o fone já estiver com outra pessoa, o dinheiro volta sozinho.
- **Recepção ao vivo:** tela para a TV do balcão com cada fone em 3D, quem está com ele e a contagem regressiva. Quando alguém paga, aparece "LIBERADO! Entregue o fone X para Fulano" com som. Atrasou, o card pisca em vermelho e toca um alerta. Tocar no fone dá baixa na devolução.
- **Notificação no celular:** 10 min antes de acabar e quando passa do horário, mesmo com o app fechado (no iPhone, com o app instalado na tela inicial).
- **Fone em 3D:** desenhado pelo tipo e pela cor, ou o modelo real (`.glb`) enviado no painel.

## Rodar local

```bash
cd backend
npm install
npm start          # http://localhost:5070
```

Sem as chaves do Mercado Pago, roda em **modo teste**: o Pix é fictício (botão "Simular pagamento") e o cartão de teste é `4111 1111 1111 1111`.

No primeiro start o servidor cria o usuário `admin` do painel e mostra a senha no terminal (ou usa `ADMIN_PASSWORD`). Troque depois em **Minha conta**.

O sistema começa **sem fones**: cadastre cada um no painel, em **Fones e QR**, e imprima a etiqueta com o QR dele (botão **QR** do fone, ou **Imprimir todos os QRs** para uma folha A4). Os planos 1 hora, Semana e Mês vêm prontos e podem ser ajustados.

## Colocar no ar (produção)

1. **Servidor 24 h com Node 22.13+** (Render, Railway, Fly, uma VPS...). Tem um `Dockerfile` na raiz. Precisa de **disco persistente** em `backend/data` (banco) e `backend/uploads` (fotos e modelos 3D), senão os dados somem a cada deploy.
2. **Domínio com HTTPS** apontando para o servidor (ex.: `gympulse.com.br`).
3. **Mercado Pago** (conta da academia):
   - Suas integrações → Criar aplicação → **Credenciais de produção**: copie o *Access Token* e a *Public Key*.
   - Suas integrações → sua aplicação → **Webhooks**: URL `https://SEU-DOMINIO/api/fones/webhook`, evento **Pagamentos**. Copie a **assinatura secreta**.
   - A conta precisa ter **chave Pix** cadastrada.
4. **Variáveis** (veja `backend/.env.example`): `APP_URL`, `ADMIN_PASSWORD`, `PAGAMENTO=mercadopago`, `MP_ACCESS_TOKEN`, `MP_PUBLIC_KEY`, `MP_WEBHOOK_SECRET`, `TRUST_PROXY=1`.
5. Abra o painel: o quadro **Mercado Pago conectado** mostra se está tudo certo e o endereço do webhook para copiar.
6. Faça um aluguel real de R$ 1,00 (crie um plano de teste no painel) e confira que libera e aparece na Recepção ao vivo. Depois apague o plano.
7. **Placa:** `placa/placa-recepcao.pdf` (A5) e `placa/placa-recepcao.png` já apontam para `https://gympulse.net/`. Se o domínio mudar, troque `ENDERECO` em `placa/placa.html`, abra no navegador e salve como PDF em A5.
8. **Backup:** copie `backend/data/fones.db` todo dia (é um arquivo só).

| Variável | Para quê |
|---|---|
| `APP_URL` | endereço público com https (QRs dos fones e da recepção, webhook e notificações) |
| `ADMIN_USER` / `ADMIN_PASSWORD` | primeiro acesso ao painel |
| `PAGAMENTO` | `mercadopago` ou `teste` (sem chave = teste) |
| `MP_ACCESS_TOKEN` / `MP_PUBLIC_KEY` | credenciais de produção do Mercado Pago |
| `MP_WEBHOOK_SECRET` | assinatura secreta do webhook (confere que o aviso veio do Mercado Pago) |
| `TRUST_PROXY` | `1` atrás de proxy/HTTPS, para o limite por IP funcionar |
| `PORT` | porta (padrão 5070) |

### Regras do Mercado Pago que mudam o comportamento

- O Pix vale **30 minutos** (mínimo do Mercado Pago), e o fone fica reservado esse tempo.
- Cartão salvo **exige o CVV** a cada cobrança. Por isso a multa de atraso **não** é cobrada sozinha no cartão: fica em aberto e bloqueia novos aluguéis até a pessoa pagar (Pix ou cartão). A academia pode dispensar a multa no painel.
- O Mercado Pago exige **e-mail** do pagador: o app pede no primeiro aluguel e manda o comprovante para ele.

## Fone em 3D

- **Sem arquivo:** o 3D é desenhado por código a partir do **tipo** (de cabeça, ou de ouvido com estojo) e da **cor** cadastrados no painel.
- **Com arquivo `.glb`:** no painel, em **Fones e QR**, envie o modelo 3D real (até 30 MB). Modelos realistas existem para comprar ou baixar em CGTrader e Sketchfab, no formato **glb**. Confira a licença.

A biblioteca 3D (three.js, licença MIT) fica em `frontend/vendor/three/` e só carrega quando precisa.

## Demonstração (GitHub Pages)

O branch `gh-pages` tem só a pasta `frontend`. No `github.io` (ou com `?demo`) o app usa o `frontend/demo-api.js`, que simula o servidor no navegador: nada é cobrado e o painel aceita qualquer login. Quando o servidor de verdade estiver no ar, troque o `index.html` do `gh-pages` por um redirecionamento para o domínio (mantendo `?f=`), para os QRs antigos continuarem funcionando.

```bash
git branch -D gh-pages; git subtree split --prefix frontend -b gh-pages
git push -f origin gh-pages
```
