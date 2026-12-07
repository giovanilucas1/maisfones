# Mais Fones · Aluguel de fones por QR code

Sistema próprio, separado do site da Mais Team: a pessoa lê o QR colado no fone, escolhe o plano (1 hora, semana, mês) e paga com Pix ou cartão. O aluguel é liberado sozinho quando o pagamento cai. Quem passa do horário paga multa de atraso, cobrada automaticamente no cartão salvo quando houver um.

| Parte | Endereço |
|---|---|
| App do cliente (PWA) | `/` · QR de cada fone: `/?f=CODIGO` |
| Painel | `/admin` |

## Rodar local

```bash
cd backend
npm install
npm start          # http://localhost:5070
```

No primeiro start o servidor cria o usuário `admin` do painel e mostra a senha no terminal. Para escolher a senha, defina `ADMIN_PASSWORD` no `backend/.env`. Troque a senha depois em **Minha conta**.

## Configuração (`backend/.env`)

| Variável | Para quê |
|---|---|
| `PORT` | porta (padrão 5070) |
| `ADMIN_USER` / `ADMIN_PASSWORD` | primeiro acesso ao painel |
| `PAGAMENTO` | gateway de pagamento (hoje só existe `teste`) |
| `TRUST_PROXY` | atrás de Nginx/Cloudflare, para o limite por IP funcionar |

## Pagamento

Hoje roda em **modo de teste**: o Pix é fictício (tem um botão "Simular pagamento") e o cartão de teste é `4111 1111 1111 1111`. Para cobrar de verdade, falta:

1. escolher o gateway (Mercado Pago, Asaas...) e criar a conta no CNPJ;
2. implementar `criarPix` e `cobrarCartao` em `backend/src/pagamento.js`;
3. trocar `tokenizarCartao` em `frontend/fones.js` pelo SDK do gateway (o número do cartão nunca passa pelo servidor);
4. ligar o webhook `POST /api/fones/webhook` (validar a assinatura do gateway).

O servidor precisa ficar no ar 24 horas para receber a confirmação do Pix. GitHub Pages não serve.

## Fone em 3D

Cada fone aparece em 3D no app: nos cards, no palco da página do fone (gira sozinho e com o dedo) e em tela cheia no botão **Ver em 3D** (gira para todos os lados e dá zoom com dois dedos).

- **Sem arquivo:** o 3D é desenhado por código a partir do **tipo** (de cabeça, ou de ouvido com estojo tipo AirPods) e da **cor** cadastrados no painel.
- **Com arquivo `.glb`:** no painel, em **Fones e QR**, envie o modelo 3D real do fone (até 30 MB). O app centraliza, ajusta o tamanho e mostra o modelo de verdade. Modelos realistas de fones (inclusive JBL) existem para comprar ou baixar em sites como CGTrader e Sketchfab, no formato **glb**. Confira a licença antes de usar.

A biblioteca 3D (three.js, licença MIT) fica em `frontend/vendor/three/` e só carrega quando o app precisa.

## Demonstração (GitHub Pages)

O branch `gh-pages` tem só a pasta `frontend`. No `github.io` (ou com `?demo` no endereço) o app usa o `frontend/demo-api.js`, que simula o servidor dentro do navegador: os dados ficam no próprio celular, nada é cobrado e o painel aceita qualquer usuário e senha.

Para atualizar a demo depois de mudar o frontend:

```bash
git subtree split --prefix frontend -b gh-pages
git push -f origin gh-pages
```
