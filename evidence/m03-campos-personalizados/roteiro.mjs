// Prova pela tela do M03 (campos personalizados), como um gestor e um corretor fariam.
// Rodar com o app em http://localhost:3000, o Supabase local e o módulo instalado,
// e pelo menos um imóvel cadastrado (o M02 deixa os seus):
//   SENHA_M02=... CHROME_CANAL=chrome node evidence/m03-campos-personalizados/roteiro.mjs
// Contas: gerente@ e corretor@imobiliaria-exemplo.local.
import { chromium } from "@playwright/test";
import path from "node:path";
import { fileURLToPath } from "node:url";

const AQUI = path.dirname(fileURLToPath(import.meta.url));
const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const SENHA = process.env.SENHA_M02;
if (!SENHA) throw new Error("uso: SENHA_M02=... node roteiro.mjs");

const DESKTOP = { width: 1366, height: 900 };
const CELULAR = { width: 360, height: 780 };
const log = (...a) => console.log("[m03]", ...a);
const foto = (nome) => path.join(process.env.EVIDENCIA_DIR ?? AQUI, nome);

async function entrar(browser, email, viewport) {
  const ctx = await browser.newContext({ viewport, baseURL: BASE, locale: "pt-BR" });
  const page = await ctx.newPage();
  await page.goto("/login");
  await page.getByLabel(/e-?mail/i).fill(email);
  await page.getByLabel(/senha/i).fill(SENHA);
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 120_000 });
  return { ctx, page };
}

async function abrirCampos(page) {
  await page.goto("/app/imoveis/campos", { waitUntil: "networkidle", timeout: 180_000 });
  await page.getByRole("heading", { level: 1, name: "Campos dos imóveis" }).waitFor();
}

const CAMPOS = [
  { nome: "Piscina", tipo: "sim_nao", busca: true },
  { nome: "Andar", tipo: "numero", busca: true },
  { nome: "Posição do sol", tipo: "lista", opcoes: ["Manhã", "Tarde"], busca: true },
  { nome: "Observação da chave", tipo: "texto" },
];

const browser = await chromium.launch(
  process.env.CHROME_CANAL ? { channel: process.env.CHROME_CANAL } : {},
);
try {
  const g = await entrar(browser, "gerente@imobiliaria-exemplo.local", DESKTOP);
  const p = g.page;

  // ── A porta: botão "Campos" na lista de Imóveis ─────────────────────────
  await p.goto("/app/imoveis", { waitUntil: "networkidle", timeout: 180_000 });
  await p.getByRole("link", { name: "Campos" }).click();
  await p.getByRole("heading", { level: 1, name: "Campos dos imóveis" }).waitFor();

  // Limpa sobra de uma rodada anterior, para começar do estado vazio.
  for (const c of CAMPOS) {
    const apagar = p.getByRole("button", { name: `Apagar o campo ${c.nome}` });
    if (await apagar.count()) {
      await apagar.click();
      await p.getByRole("button", { name: "Apagar campo" }).click();
      await p.getByText("Campo apagado").first().waitFor();
      // Recarrega antes de procurar o próximo: a lista se refaz depois do aviso.
      await abrirCampos(p);
    }
  }
  await p.screenshot({ path: foto("01-campos-vazio-gestor-desktop.png"), fullPage: true });

  // ── Campos-base: nenhum botão de apagar ─────────────────────────────────
  const botoesNaBase = await p.getByTestId("campos-base").getByRole("button").count();
  log("campos-base: botões =", botoesNaBase);

  // ── Texto livre não oferece "usar na busca" ─────────────────────────────
  await p.getByRole("button", { name: "Criar campo" }).click();
  const dialogo = p.getByRole("dialog");
  await dialogo.getByLabel("Tipo").selectOption("texto");
  log("texto: 'usar na busca' presente =", await dialogo.getByLabel("Usar na busca").count());
  await dialogo.getByLabel("Tipo").selectOption("lista");
  await dialogo.getByLabel("Nome").fill("Cidade");
  await dialogo.getByRole("button", { name: "Criar campo" }).click();
  await dialogo.getByText("Esse nome já é de um campo-base.").waitFor();
  await dialogo.getByText("Escreva pelo menos uma opção.").waitFor();
  log("nome de campo-base e lista sem opção: recusados na tela");
  await p.screenshot({ path: foto("02-validacao-novo-campo-desktop.png"), fullPage: true });
  await p.keyboard.press("Escape");

  // ── Um campo de cada tipo ───────────────────────────────────────────────
  for (const c of CAMPOS) {
    const abrir = p.getByRole("button", { name: /^(Novo campo|Criar campo)$/ }).first();
    await abrir.click();
    const d = p.getByRole("dialog");
    await d.getByLabel("Nome").fill(c.nome);
    await d.getByLabel("Tipo").selectOption(c.tipo);
    if (c.opcoes) await d.getByLabel("Opções").fill(c.opcoes.join("\n"));
    if (c.busca) await d.getByLabel("Usar na busca").check();
    if (c.tipo === "lista") {
      await p.screenshot({ path: foto("03-novo-campo-lista-desktop.png"), fullPage: true });
    }
    await d.getByRole("button", { name: "Criar campo" }).click();
    await p.getByText("Campo criado").first().waitFor();
    await d.waitFor({ state: "detached" });
    await p.getByRole("heading", { level: 3, name: c.nome }).waitFor();
  }
  log("criados os 4 campos");

  // ── Ordem: "Andar" sobe para o primeiro lugar ───────────────────────────
  await p.getByRole("button", { name: "Subir o campo Andar" }).click();
  await p.getByText("Ordem salva").first().waitFor();
  await p.waitForLoadState("networkidle");
  const ordem = await p.getByTestId("campo-personalizado").locator("h3").allTextContents();
  log("ordem depois de subir Andar:", ordem.join(" > "));
  await p.screenshot({ path: foto("04-campos-criados-gestor-desktop.png"), fullPage: true });

  // ── O formulário do imóvel mostra cada tipo com o controle certo ────────
  await p.goto("/app/imoveis", { waitUntil: "networkidle" });
  await p.getByTestId("imovel-da-lista").first().getByRole("link").first().click();
  await p.waitForURL(/\/app\/imoveis\/[0-9a-f-]{36}$/);
  const idImovel = p.url().split("/").pop();
  const ctrl = {
    piscina: await p.getByLabel("Piscina").getAttribute("type"),
    andar: await p.getByLabel("Andar").getAttribute("inputmode"),
    sol: await p.getByLabel("Posição do sol").evaluate((e) => e.tagName),
    obs: await p.getByLabel("Observação da chave").getAttribute("type"),
  };
  log("controles:", JSON.stringify(ctrl));

  // Lista: só as opções cadastradas (mais o "Não informado").
  const opcoes = await p
    .getByLabel("Posição do sol")
    .evaluate((s) => [...s.options].map((o) => o.textContent));
  log("opções da lista:", opcoes.join(" | "));

  // Número inválido: mensagem no campo, nada salvo.
  await p.getByLabel("Andar").fill("térreo");
  await p.getByTestId("salvar-imovel").click();
  await p.getByText("Use só números. Ex.: 12 ou 3,5").waitFor();
  await p.screenshot({ path: foto("05-numero-invalido-desktop.png"), fullPage: true });

  await p.getByLabel("Piscina").check();
  await p.getByLabel("Andar").fill("12");
  await p.getByLabel("Posição do sol").selectOption("Tarde");
  await p.getByLabel("Observação da chave").fill("Chave na portaria, com o Sr. Lauro");
  await p.getByTestId("salvar-imovel").click();
  await p.getByText("Imóvel salvo").first().waitFor();

  // Os valores voltam ao editar (recarrega a página do zero).
  await p.reload({ waitUntil: "networkidle" });
  const volta = {
    piscina: await p.getByLabel("Piscina").isChecked(),
    andar: await p.getByLabel("Andar").inputValue(),
    sol: await p.getByLabel("Posição do sol").inputValue(),
    obs: await p.getByLabel("Observação da chave").inputValue(),
  };
  log("valores ao reabrir:", JSON.stringify(volta));
  await p.screenshot({ path: foto("06-imovel-com-campos-desktop.png"), fullPage: true });

  // ── Celular ─────────────────────────────────────────────────────────────
  const gc = await entrar(browser, "gerente@imobiliaria-exemplo.local", CELULAR);
  await abrirCampos(gc.page);
  await gc.page.screenshot({ path: foto("07-campos-gestor-360.png"), fullPage: true });
  const extra = await gc.page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  log("360px campos: rolagem lateral (px) =", extra);
  await gc.page.goto(`/app/imoveis/${idImovel}`, { waitUntil: "networkidle" });
  await gc.page.getByText("Outros campos").scrollIntoViewIfNeeded();
  await gc.page.screenshot({ path: foto("08-imovel-campos-360.png"), fullPage: true });

  // ── Apagar pede confirmação e tira o valor de todos os imóveis ──────────
  await abrirCampos(p);
  await p.getByRole("button", { name: "Apagar o campo Piscina" }).click();
  const alerta = p.getByRole("alertdialog");
  const textoDoAlerta = await alerta.textContent();
  log("confirmação:", textoDoAlerta?.replace(/\s+/g, " "));
  await p.screenshot({ path: foto("09-confirmar-apagar-desktop.png"), fullPage: true });
  await alerta.getByRole("button", { name: "Apagar campo" }).click();
  await p.getByText("Campo apagado").first().waitFor();
  console.log(JSON.stringify({ idImovel }));

  // ── Corretor: sem porta, tela fecha, banco recusa ───────────────────────
  const c = await entrar(browser, "corretor@imobiliaria-exemplo.local", CELULAR);
  await c.page.goto("/app/imoveis", { waitUntil: "networkidle", timeout: 180_000 });
  log("corretor: botão Campos =", await c.page.getByRole("link", { name: "Campos" }).count());
  await c.page.goto("/app/imoveis/campos");
  // O redirecionamento chega depois do esqueleto de carregamento (streaming):
  // espera o destino, não o primeiro "networkidle".
  await c.page.waitForURL((u) => u.pathname === "/app/imoveis", { timeout: 120_000 });
  await c.page.getByTestId("imovel-da-lista").first().waitFor();
  log("corretor em /app/imoveis/campos foi para:", new URL(c.page.url()).pathname);
  const recusa = await c.page.request.post("/api/v1/imoveis/campos", {
    data: { nome: "Churrasqueira", tipo: "sim_nao", usar_na_busca: false },
    headers: { origin: BASE },
  });
  log("corretor POST /api/v1/imoveis/campos:", recusa.status());
  await c.page.screenshot({ path: foto("10-corretor-sem-campos-360.png"), fullPage: true });

  // O corretor (sem permissão de editar) vê a ficha, com os valores que sobraram.
  await c.page.goto(`/app/imoveis/${idImovel}`, { waitUntil: "networkidle" });
  const naFicha = await c.page.getByTestId("valor-personalizado").allTextContents();
  log("ficha do corretor:", naFicha.join(" | "));
  await c.page.screenshot({ path: foto("11-ficha-corretor-360.png"), fullPage: true });
} finally {
  await browser.close();
}
