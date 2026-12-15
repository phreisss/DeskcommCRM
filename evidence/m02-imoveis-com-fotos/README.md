# M02 — Imóveis com fotos: prova pela tela

Capturado em 15/12/2026 com `roteiro.mjs` (Playwright dirigindo o Google Chrome), contra o app em
`pnpm dev`, o Supabase local e o módulo `imobiliario` instalado, com a migration 9719 aplicada.
Contas da Imobiliária Exemplo: `gerente@` (manager) e `corretor@` (agent). O roteiro começa da lista
vazia e termina com a permissão do corretor desligada de novo.

| Critério de aceite (docs/imobiliario/tickets.md, M02) | Medido | Captura |
| --- | --- | --- |
| Cadastrar com todos os campos-base e 3 fotos: aparece na lista com a primeira foto | a capa na lista é a primeira foto do imóvel (`true`) | 03, 05 |
| Obrigatórios vazios impedem salvar com mensagem clara | uma mensagem embaixo de cada campo, nada gravado | 02 |
| Dinheiro em centavos, mostrado em reais | banco: `preco_cents = 45000000`, `condominio_cents = 38000`; tela: R$ 450.000,00 | 05 |
| Vendido sai de "disponíveis" e da busca do agente | filtro "Disponíveis": 2 de 3; banco: `ativo = false` no vendido | 06 |
| Reordenar muda a capa | "Tornar esta foto a capa": a antiga segunda foto vira a primeira | 04 |
| Filtros por cidade, finalidade, faixa de preço e quartos | `gravatai` + venda + R$ 100 mil a 500 mil + 3 quartos: 1 de 3 | 07 |
| Permissão desligada: o corretor não vê o botão e o banco recusa | 0 botões; `POST /api/v1/imoveis` = 403 | 10 |
| Permissão ligada: funciona | 1 botão; `POST /api/v1/imoveis` = 201 | 11, 12 |
| Imóveis de outra imobiliária nunca aparecem | provado no banco: `tests/invariants/imobiliario-imoveis.test.ts` | — |

360 px: sem rolagem lateral (0 px) na lista e na página do imóvel (08, 09). No celular os filtros
ficam atrás do botão "Filtros" (12); na primeira medida eles ocupavam a primeira tela inteira.

Auditoria gravada durante a prova: `imovel.created`, `imovel.updated`, `imovel.photo_added`,
`imovel.photos_updated`, `imobiliario.configuracao_updated`.

Para repetir:

```bash
SENHA_M02=... CHROME_CANAL=chrome node evidence/m02-imoveis-com-fotos/roteiro.mjs <pasta-com-fachada.jpg-sala.jpg-cozinha.png>
```
