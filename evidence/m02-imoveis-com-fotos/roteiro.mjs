// Prova pela tela do M02 (imóveis com fotos), como um gestor e um corretor fariam.
// Rodar com o app em http://localhost:3000, o Supabase local e o módulo instalado:
//   node evidence/m02-imoveis-com-fotos/roteiro.mjs <pasta-das-fotos>
// Contas: gerente@ e corretor@imobiliaria-exemplo.local (senha em SENHA_M02).
import { chromium } from "@playwright/test";
import path from "node:path";
import { fileURLToPath } from "node:url";

const AQUI = path.dirname(fileURLToPath(import.meta.url));
const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const SENHA = process.env.SENHA_M02;
const FOTOS = process.argv[2];
if (!SENHA || !FOTOS) throw new Error("uso: SENHA_M02=... node roteiro.mjs <pasta-das-fotos>");

const DESKTOP = { width: 1366, height: 900 };
const CELULAR = { width: 360, height: 780 };
const log = (...a) => console.log("[m02]", ...a);
const foto = (nome) => path.join(process.env.EVIDENCIA_DIR ?? AQUI, nome);

async function entrar(browser, email, viewport) {
  const ctx = await browser.newContext({ viewport, baseURL: BASE, locale: "pt-BR" });
  const page = await ctx.newPage();
  await page.goto("/login");
  await page.getByLabel(/e-?mail/i).fill(email);
  await page.getByLabel(/senha/i).fill(SENHA);
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 90_000 });
  return { ctx, page };
}

async function abrirImoveis(page, qs = "") {
  await page.goto(`/app/imoveis${qs}`, { waitUntil: "networkidle", timeout: 120_000 });
  await page.getByRole("heading", { level: 1, name: "Imóveis" }).waitFor();
}

// CHROME_CANAL=chrome usa o Google Chrome instalado (WSL sem as libs do Chromium).
const browser = await chromium.launch(
  process.env.CHROME_CANAL ? { channel: process.env.CHROME_CANAL } : {},
);
try {
  // ── Gestor: estado vazio, interruptor desligado ─────────────────────────
  const g = await entrar(browser, "gerente@imobiliaria-exemplo.local", DESKTOP);
  await abrirImoveis(g.page);
  const chave = g.page.getByRole("switch", { name: "Corretores podem cadastrar imóveis" });
  if ((await chave.getAttribute("aria-checked")) === "true") {
    await chave.click();
    await g.page.waitForResponse((r) => r.url().includes("/api/v1/imoveis/configuracao"));
  }
  await g.page.screenshot({ path: foto("01-vazio-gestor-desktop.png"), fullPage: true });

  // ── Obrigatórios vazios: mensagem em cada campo ─────────────────────────
  await g.page.getByRole("link", { name: "Cadastrar o primeiro imóvel" }).click();
  await g.page.getByRole("heading", { level: 1, name: "Cadastrar imóvel" }).waitFor();
  await g.page.getByTestId("salvar-imovel").click();
  await g.page.getByText("Informe o título do imóvel.").waitFor();
  for (const m of [
    "Informe o preço.",
    "Escolha se é venda, aluguel ou os dois.",
    "Escolha o tipo do imóvel.",
    "Informe a cidade.",
  ]) {
    await g.page.getByText(m).waitFor();
  }
  log("obrigatórios vazios: mensagens por campo OK");
  await g.page.screenshot({ path: foto("02-obrigatorios-vazios-desktop.png"), fullPage: true });

  // ── Cadastro completo ───────────────────────────────────────────────────
  const f = g.page;
  await f.getByLabel("Título").fill("Casa com pátio no Centro");
  await f.getByLabel("Finalidade").selectOption("venda");
  await f.getByLabel("Tipo").selectOption("casa");
  await f.getByLabel("Cidade").fill("Gravataí");
  await f.getByLabel("Bairro (opcional)").fill("Centro");
  await f.getByLabel("Preço (R$)").fill("450.000,00");
  await f.getByLabel("Condomínio (R$, opcional)").fill("380,00");
  await f.getByLabel("Quartos").fill("3");
  await f.getByLabel("Suítes").fill("1");
  await f.getByLabel("Vagas").fill("2");
  await f.getByLabel("Área (m²)").fill("140");
  await f
    .getByLabel("Descrição (opcional)")
    .fill("Casa térrea com pátio, churrasqueira e dois carros na garagem.");
  await f.getByLabel("Link do anúncio (opcional)").fill("https://exemplo.com/casa-centro");
  await f.getByTestId("salvar-imovel").click();
  await f.waitForURL(/\/app\/imoveis\/[0-9a-f-]{36}$/, { timeout: 60_000 });
  const idCasa = f.url().split("/").pop();
  log("cadastrado", idCasa);

  // ── 3 fotos ─────────────────────────────────────────────────────────────
  await f
    .getByTestId("arquivo-foto")
    .setInputFiles([
      path.join(FOTOS, "fachada.jpg"),
      path.join(FOTOS, "sala.jpg"),
      path.join(FOTOS, "cozinha.png"),
    ]);
  await f.waitForFunction(
    () => document.querySelectorAll('[data-testid="foto-do-imovel"] img').length === 3,
    null,
    { timeout: 60_000 },
  );
  const ordemAntes = await f
    .locator('[data-testid="foto-do-imovel"] img')
    .evaluateAll((els) => els.map((e) => new URL(e.src).pathname));
  await f.screenshot({ path: foto("03-tres-fotos-desktop.png"), fullPage: true });

  // ── Reordenar: a segunda vira capa ──────────────────────────────────────
  await f.getByRole("button", { name: "Tornar esta foto a capa" }).first().click();
  await f.getByText("Nova capa salva").waitFor();
  await f.waitForFunction(
    (antes) => {
      const img = document.querySelector('[data-testid="foto-do-imovel"] img');
      return img && new URL(img.src).pathname === antes;
    },
    ordemAntes[1],
    { timeout: 30_000 },
  );
  log("reordenar: a capa agora é a antiga segunda foto");
  await f.screenshot({ path: foto("04-capa-trocada-desktop.png"), fullPage: true });

  // ── Mais dois imóveis pela tela de cadastro (aluguel em Canoas; um vendido) ──
  async function cadastrar(dados) {
    await f.goto("/app/imoveis/novo", { waitUntil: "networkidle" });
    await f.getByLabel("Título").fill(dados.nome);
    await f.getByLabel("Finalidade").selectOption(dados.finalidade);
    await f.getByLabel("Tipo").selectOption(dados.tipo);
    await f.getByLabel("Cidade").fill(dados.cidade);
    await f.getByLabel("Preço (R$)").fill(dados.preco);
    await f.getByLabel("Quartos").fill(dados.quartos);
    await f.getByTestId("salvar-imovel").click();
    await f.waitForURL(/\/app\/imoveis\/[0-9a-f-]{36}$/, { timeout: 60_000 });
    return f.url().split("/").pop();
  }
  await cadastrar({
    nome: "Apartamento 2 dormitórios perto da estação",
    finalidade: "aluguel",
    tipo: "apartamento",
    cidade: "Canoas",
    preco: "1.800,00",
    quartos: "2",
  });
  const idVendido = await cadastrar({
    nome: "Cobertura com terraço",
    finalidade: "venda",
    tipo: "cobertura",
    cidade: "Gravataí",
    preco: "980.000,00",
    quartos: "4",
  });
  // Status pela tela: Situação → Vendido.
  await f.getByLabel("Situação").selectOption("vendido");
  await f.getByTestId("salvar-imovel").click();
  await f.getByText("Imóvel salvo").waitFor();
  await f
    .getByText("Fora da situação Disponível, o atendente de IA não oferece este imóvel.")
    .waitFor();
  log("vendido pela tela", idVendido);

  // ── Lista: capa, preço em reais ─────────────────────────────────────────
  await abrirImoveis(f);
  await f.getByTestId("capa-do-imovel").first().waitFor();
  const capaNaLista = await f
    .getByTestId("capa-do-imovel")
    .first()
    .evaluate((e) => new URL(e.src).pathname);
  log("capa na lista = foto de capa do imóvel:", capaNaLista === ordemAntes[1]);
  await f.getByText("R$ 450.000,00").waitFor();
  await f.screenshot({ path: foto("05-lista-gestor-desktop.png"), fullPage: true });

  // ── Filtros ─────────────────────────────────────────────────────────────
  await f.getByLabel("Situação").selectOption("disponivel");
  await f.getByTestId("aplicar-filtros").click();
  await f.waitForURL(/status=disponivel/);
  await f.getByText("2 de 3 imóveis").waitFor();
  await f.screenshot({ path: foto("06-filtro-disponiveis-desktop.png"), fullPage: true });
  await abrirImoveis(
    f,
    "?cidade=gravatai&finalidade=venda&preco_min_cents=10000000&preco_max_cents=50000000&quartos_min=3",
  );
  await f.getByText("1 de 3 imóveis").waitFor();
  log("filtros cidade+finalidade+faixa+quartos: 1 de 3");
  await f.screenshot({ path: foto("07-filtros-combinados-desktop.png"), fullPage: true });

  // ── Celular ─────────────────────────────────────────────────────────────
  const gc = await entrar(browser, "gerente@imobiliaria-exemplo.local", CELULAR);
  await abrirImoveis(gc.page);
  await gc.page.screenshot({ path: foto("08-lista-gestor-360.png"), fullPage: true });
  await gc.page.goto(`/app/imoveis/${idCasa}`, { waitUntil: "networkidle" });
  await gc.page.screenshot({ path: foto("09-imovel-gestor-360.png"), fullPage: true });
  const larguraExtra = await gc.page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  log("360px: rolagem lateral (px) =", larguraExtra);

  // ── Corretor sem a permissão: sem botão, banco recusa ───────────────────
  const c = await entrar(browser, "corretor@imobiliaria-exemplo.local", CELULAR);
  await abrirImoveis(c.page);
  const botaoSem = await c.page.getByRole("link", { name: "Cadastrar imóvel" }).count();
  const recusa = await c.page.request.post("/api/v1/imoveis", {
    data: {
      nome: "Tentativa",
      preco_cents: 100,
      finalidade: "venda",
      tipo: "casa",
      cidade: "Gravataí",
    },
    headers: { origin: BASE },
  });
  log("corretor sem permissão: botões =", botaoSem, "| POST status =", recusa.status());
  await c.page.screenshot({ path: foto("10-corretor-sem-permissao-360.png"), fullPage: true });

  // ── Gestor liga; corretor passa a ver e cadastrar ───────────────────────
  await abrirImoveis(f);
  await f.getByRole("switch", { name: "Corretores podem cadastrar imóveis" }).click();
  await f.getByText("Corretores liberados para cadastrar imóveis").waitFor();
  await f.screenshot({ path: foto("11-permissao-ligada-gestor-desktop.png"), fullPage: true });
  await abrirImoveis(c.page);
  const botaoCom = await c.page.getByRole("link", { name: "Cadastrar imóvel" }).count();
  const aceito = await c.page.request.post("/api/v1/imoveis", {
    data: {
      nome: "Kitnet do corretor",
      preco_cents: 90_000,
      finalidade: "aluguel",
      tipo: "kitnet",
      cidade: "Cachoeirinha",
    },
    headers: { origin: BASE },
  });
  log("corretor com permissão: botões =", botaoCom, "| POST status =", aceito.status());
  await c.page.reload({ waitUntil: "networkidle" });
  await c.page.screenshot({ path: foto("12-corretor-com-permissao-360.png"), fullPage: true });

  // Volta ao padrão (desligado), para a próxima prova começar do mesmo lugar.
  await abrirImoveis(f);
  await f.getByRole("switch", { name: "Corretores podem cadastrar imóveis" }).click();
  await f.getByText("Só gestores cadastram imóveis agora").waitFor();
  console.log(JSON.stringify({ idCasa, idVendido }));
} finally {
  await browser.close();
}
