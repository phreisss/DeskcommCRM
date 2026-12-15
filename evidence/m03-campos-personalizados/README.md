# M03 — Campos personalizados: prova pela tela

Capturado em 15/12/2026 com `roteiro.mjs` (Playwright dirigindo o Google Chrome), contra o app em
`pnpm dev`, o Supabase local e o módulo `imobiliario` instalado, com a migration 9723 aplicada.
Contas da Imobiliária Exemplo: `gerente@` (manager) e `corretor@` (agent). O roteiro apaga as sobras
de uma rodada anterior, começa sem campos personalizados e usa um imóvel que o M02 deixou.

| Critério de aceite (docs/imobiliario/tickets.md, M03) | Medido | Captura |
| --- | --- | --- |
| Um campo de cada tipo aparece no formulário com o controle certo | Piscina = `checkbox`, Andar = `inputmode=decimal`, Posição do sol = `SELECT`, Observação = `text` | 04, 06 |
| Os valores salvos voltam corretos ao editar | depois de recarregar: `true`, `12`, `Tarde`, `Chave na portaria, com o Sr. Lauro` | 06 |
| Lista só aceita as opções cadastradas (tela e banco) | tela: opções = Não informado, Manhã, Tarde; banco: `Noite` recusado (23514) pela função e direto na tabela — `tests/invariants/imobiliario-campos.test.ts` | 03, 06 |
| "Usar na busca" não existe para texto | com o tipo Texto, a caixa "Usar na busca" some (0 elementos); banco recusa — mesmo arquivo | 02 |
| Não existe opção de apagar campos-base | 0 botões na seção "Campos-base" | 01 |
| Apagar pede confirmação e tira o valor de todos os imóveis | "Apagar o campo “Piscina”? O valor dele sai de 1 imóvel. Isso não se desfaz."; depois, a ficha não mostra mais Piscina | 09, 11 |
| Corretor não acessa a tela de campos (tela e banco) | 0 botões "Campos"; `/app/imoveis/campos` leva a `/app/imoveis`; `POST /api/v1/imoveis/campos` = 403 | 10 |

Também medido: nome de campo-base ("Cidade") e lista sem opção são recusados no próprio diálogo (02);
número inválido ("térreo") mostra "Use só números. Ex.: 12 ou 3,5" e não salva (05); "Subir o campo
Andar" muda a ordem para Andar > Piscina > Posição do sol > Observação da chave, e é essa a ordem no
formulário (04, 06). O corretor, sem permissão de editar, vê os valores na ficha (11).

360 px: sem rolagem lateral (0 px) na tela de campos (07); formulário do imóvel com os campos em uma
coluna (08).

Auditoria gravada durante a prova: `imovel.campo_created`, `imovel.campos_reordered`,
`imovel.campo_deleted`, `imovel.updated`.

Para repetir (o `@playwright/test` do repositório não abre o Chromium no WSL; use o Chrome do Windows
com `playwright-core` numa pasta do Windows e o app em `pnpm dev` no WSL):

```bash
SENHA_M02=... CHROME_CANAL=chrome node evidence/m03-campos-personalizados/roteiro.mjs
```

Se o `.env.local` aponta `SUPABASE_SERVER_URL` para `host.docker.internal` (o app em contêiner), suba
o `pnpm dev` com `SUPABASE_SERVER_URL=http://localhost:54321`; senão o login falha com "fetch failed".
