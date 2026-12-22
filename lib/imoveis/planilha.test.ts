import { describe, expect, it } from "vitest";

import type { CampoPersonalizado } from "@/lib/imoveis/campos";
import { cadastroDaLinha, lerPlanilhaDeImoveis, planilhaDosImoveis } from "@/lib/imoveis/planilha";
import type { Imovel } from "@/lib/imoveis/servidor";
import { parseImportFile, type SheetMatrix } from "@/lib/planilha/ler-arquivo";

const CABECALHO = ["Código", "Título", "Finalidade", "Tipo", "Cidade", "Bairro", "Preço", "Quartos"];

function planilha(linhas: string[][], headers: string[] = CABECALHO): SheetMatrix {
  return { headers, rows: linhas, rowNumbers: linhas.map((_, i) => i + 2) };
}

const SEM_CAMPOS: CampoPersonalizado[] = [];

describe("lerPlanilhaDeImoveis", () => {
  it("cada linha válida vira um imóvel pronto para gravar, com o código e a linha da planilha", () => {
    const lido = lerPlanilhaDeImoveis(
      planilha([
        ["GRV-01", "Casa com pátio", "Venda", "Casa", "Gravataí", "Centro", "450.000,00", "3"],
        ["CNS-02", "Apto perto do trensurb", "Aluguel", "Apartamento", "Canoas", "", "1800", "2"],
      ]),
      SEM_CAMPOS,
    );

    if ("erro" in lido) throw new Error(lido.erro);
    expect(lido.erros).toEqual([]);
    expect(lido.imoveis).toEqual([
      {
        linha: 2,
        codigo: "GRV-01",
        dados: {
          codigo: "GRV-01",
          nome: "Casa com pátio",
          finalidade: "venda",
          tipo: "casa",
          cidade: "Gravataí",
          bairro: "Centro",
          preco_cents: 45_000_000,
          quartos: 3,
        },
      },
      {
        linha: 3,
        codigo: "CNS-02",
        dados: {
          codigo: "CNS-02",
          nome: "Apto perto do trensurb",
          finalidade: "aluguel",
          tipo: "apartamento",
          cidade: "Canoas",
          bairro: null,
          preco_cents: 180_000,
          quartos: 2,
        },
      },
    ]);
  });

  it("preço ilegível e cidade vazia recusam só a própria linha, com o motivo e o valor que estava lá", () => {
    const lido = lerPlanilhaDeImoveis(
      planilha([
        ["GRV-01", "Casa com pátio", "Venda", "Casa", "Gravataí", "Centro", "quatrocentos mil", "3"],
        ["GRV-02", "Terreno de esquina", "Venda", "Terreno", "", "", "120.000", ""],
        ["CNS-03", "Kitnet mobiliada", "Aluguel", "Kitnet", "Canoas", "", "950", "1"],
      ]),
      SEM_CAMPOS,
    );

    if ("erro" in lido) throw new Error(lido.erro);
    expect(lido.imoveis.map((i) => i.codigo)).toEqual(["CNS-03"]);
    expect(lido.erros).toEqual([
      { linha: 2, motivo: 'preço não reconhecido ("quatrocentos mil") — escreva assim: 450.000,00' },
      { linha: 3, motivo: "sem cidade" },
    ]);
  });

  const CAMPOS: CampoPersonalizado[] = [
    { id: "c-piscina", nome: "Piscina", tipo: "sim_nao", opcoes: null, usar_na_busca: true, posicao: 1 },
    { id: "c-andar", nome: "Andar", tipo: "numero", opcoes: null, usar_na_busca: false, posicao: 2 },
    {
      id: "c-sol",
      nome: "Posição solar",
      tipo: "lista",
      opcoes: ["Norte", "Sul"],
      usar_na_busca: true,
      posicao: 3,
    },
    { id: "c-obs", nome: "Observação", tipo: "texto", opcoes: null, usar_na_busca: false, posicao: 4 },
  ];

  it("a coluna com o nome de um campo personalizado preenche o campo, sem ligar para maiúscula e acento", () => {
    const lido = lerPlanilhaDeImoveis(
      planilha(
        [
          ["GRV-01", "Casa com pátio", "Venda", "Casa", "Gravataí", "Centro", "450.000", "3", "sim", "2", "norte", "Aceita pet"],
          ["GRV-02", "Casa sem pátio", "Venda", "Casa", "Gravataí", "Centro", "300.000", "2", "Não", "", "", ""],
        ],
        [...CABECALHO, "piscina", "ANDAR", "Posicao Solar", "observacao"],
      ),
      CAMPOS,
    );

    if ("erro" in lido) throw new Error(lido.erro);
    expect(lido.erros).toEqual([]);
    expect(lido.colunasIgnoradas).toEqual([]);
    expect(lido.imoveis.map((i) => i.dados.campos)).toEqual([
      { "c-piscina": true, "c-andar": 2, "c-sol": "Norte", "c-obs": "Aceita pet" },
      { "c-piscina": false, "c-andar": null, "c-sol": null, "c-obs": null },
    ]);
  });

  it("valor de campo personalizado que não cabe no tipo recusa a linha e diz o que vale", () => {
    const lido = lerPlanilhaDeImoveis(
      planilha(
        [
          ["GRV-01", "Casa A", "Venda", "Casa", "Gravataí", "", "450.000", "3", "talvez", "", ""],
          ["GRV-02", "Casa B", "Venda", "Casa", "Gravataí", "", "450.000", "3", "", "térreo", ""],
          ["GRV-03", "Casa C", "Venda", "Casa", "Gravataí", "", "450.000", "3", "", "", "Leste"],
        ],
        [...CABECALHO, "Piscina", "Andar", "Posição solar"],
      ),
      CAMPOS,
    );

    if ("erro" in lido) throw new Error(lido.erro);
    expect(lido.imoveis).toEqual([]);
    expect(lido.erros).toEqual([
      { linha: 2, motivo: 'Piscina: "talvez" não é Sim nem Não' },
      { linha: 3, motivo: 'Andar: "térreo" não é número. Ex.: 12 ou 3,5' },
      { linha: 4, motivo: 'Posição solar: "Leste" não é uma das opções (Norte, Sul)' },
    ]);
  });

  it("sem código, tipo ou finalidade desconhecidos e código repetido recusam a linha", () => {
    const lido = lerPlanilhaDeImoveis(
      planilha([
        ["", "Casa sem código", "Venda", "Casa", "Gravataí", "", "450.000", "3"],
        ["GRV-02", "Sobrado", "Venda", "Sobrado", "Gravataí", "", "450.000", "3"],
        ["GRV-03", "Casa para temporada", "Temporada", "Casa", "Gravataí", "", "450.000", "3"],
        ["GRV-04", "Casa A", "Venda", "Casa", "Gravataí", "", "450.000", "3"],
        ["grv-04", "Casa A de novo", "Venda e aluguel", "Sala comercial", "Gravataí", "", "450.000", "3"],
      ]),
      SEM_CAMPOS,
    );

    if ("erro" in lido) throw new Error(lido.erro);
    expect(lido.imoveis.map((i) => i.codigo)).toEqual(["GRV-04"]);
    expect(lido.erros).toEqual([
      { linha: 2, motivo: "sem código — é ele que faz reenviar a planilha atualizar o imóvel em vez de duplicar" },
      {
        linha: 3,
        motivo:
          'tipo não reconhecido ("Sobrado") — use: Casa, Apartamento, Cobertura, Kitnet, Terreno, Chácara, Sala comercial, Loja, Galpão, Outro',
      },
      { linha: 4, motivo: 'finalidade não reconhecida ("Temporada") — use: Venda, Aluguel, Venda e aluguel' },
      { linha: 6, motivo: 'código repetido na planilha ("grv-04") — já está na linha 5' },
    ]);
  });

  it("lê as demais colunas-base e recusa número fora da régua e link sem http", () => {
    const COMPLETO = [
      "Código", "Título", "Finalidade", "Tipo", "Cidade", "Preço", "Condomínio", "Quartos",
      "Suítes", "Vagas", "Área", "Descrição", "Link do anúncio", "Situação", "Fotos",
    ];
    const lido = lerPlanilhaDeImoveis(
      planilha(
        [
          ["APT-1", "Apto 3 dorm", "Venda", "Apartamento", "Canoas", "520.000", "380,00", "3", "1", "2", "84,5", "Andar alto", "https://site.com/apt-1", "Reservado", "x.jpg"],
          ["APT-2", "Apto", "Venda", "Apartamento", "Canoas", "520.000", "", "três", "", "", "", "", "", "", ""],
          ["APT-3", "Apto", "Venda", "Apartamento", "Canoas", "520.000", "", "", "", "", "0", "", "", "", ""],
          ["APT-4", "Apto", "Venda", "Apartamento", "Canoas", "520.000", "", "", "", "", "", "", "site.com", "", ""],
          ["APT-5", "Apto", "Venda", "Apartamento", "Canoas", "520.000", "", "", "", "", "", "", "", "Alugando", ""],
        ],
        COMPLETO,
      ),
      SEM_CAMPOS,
    );

    if ("erro" in lido) throw new Error(lido.erro);
    expect(lido.colunasIgnoradas).toEqual(["Fotos"]);
    expect(lido.imoveis.map((i) => i.dados)).toEqual([
      {
        codigo: "APT-1",
        nome: "Apto 3 dorm",
        finalidade: "venda",
        tipo: "apartamento",
        cidade: "Canoas",
        preco_cents: 52_000_000,
        condominio_cents: 38_000,
        quartos: 3,
        suites: 1,
        vagas: 2,
        area_m2: 84.5,
        descricao: "Andar alto",
        link: "https://site.com/apt-1",
        status: "reservado",
      },
    ]);
    expect(lido.erros).toEqual([
      { linha: 3, motivo: 'Quartos: "três" — use um número de 0 a 99' },
      { linha: 4, motivo: 'Área: "0" — use um número maior que zero, em m²' },
      { linha: 5, motivo: 'link não reconhecido ("site.com") — comece com http:// ou https://' },
      {
        linha: 6,
        motivo: 'situação não reconhecida ("Alugando") — use: Disponível, Reservado, Vendido, Alugado, Inativo',
      },
    ]);
  });

  it("título vazio ou longo demais recusa a linha; linha toda em branco é pulada sem erro", () => {
    const lido = lerPlanilhaDeImoveis(
      planilha([
        ["GRV-01", "", "Venda", "Casa", "Gravataí", "", "450.000", "3"],
        ["", "", "", "", "", "", "", ""],
        ["GRV-03", "x".repeat(201), "Venda", "Casa", "Gravataí", "", "450.000", "3"],
        ["GRV-04", "Casa boa", "Venda", "Casa", "Gravataí", "", "450.000", "3"],
      ]),
      SEM_CAMPOS,
    );

    if ("erro" in lido) throw new Error(lido.erro);
    expect(lido.imoveis.map((i) => i.codigo)).toEqual(["GRV-04"]);
    expect(lido.erros).toEqual([
      { linha: 2, motivo: "sem título" },
      { linha: 4, motivo: "título com mais de 200 caracteres" },
    ]);
  });

  it("a planilha sem a coluna de código é recusada inteira, antes de ler as linhas", () => {
    const lido = lerPlanilhaDeImoveis(
      planilha([["Casa", "Venda", "Casa", "Gravataí", "450.000"]], ["Título", "Finalidade", "Tipo", "Cidade", "Preço"]),
      SEM_CAMPOS,
    );

    expect(lido).toEqual({
      erro: "A planilha precisa de uma coluna Código. Encontrei: Título, Finalidade, Tipo, Cidade, Preço.",
    });
  });
});

describe("cadastroDaLinha", () => {
  it("imóvel novo: a linha completa vira o cadastro, nascendo disponível", () => {
    const cadastro = cadastroDaLinha(
      {
        linha: 2,
        codigo: "GRV-01",
        dados: {
          codigo: "GRV-01",
          nome: "Casa com pátio",
          finalidade: "venda",
          tipo: "casa",
          cidade: "Gravataí",
          bairro: null,
          preco_cents: 45_000_000,
          quartos: 3,
          campos: { "c-piscina": true },
        },
      },
      undefined,
    );

    expect(cadastro).toEqual({
      ok: true,
      cadastro: {
        codigo: "GRV-01",
        nome: "Casa com pátio",
        finalidade: "venda",
        tipo: "casa",
        cidade: "Gravataí",
        preco_cents: 45_000_000,
        quartos: 3,
        status: "disponivel",
        campos: { "c-piscina": true },
      },
    });
  });

  it("imóvel novo sem as colunas obrigatórias é recusado, nomeando o que faltou", () => {
    const cadastro = cadastroDaLinha(
      { linha: 7, codigo: "GRV-09", dados: { codigo: "GRV-09", preco_cents: 30_000_000 } },
      undefined,
    );

    expect(cadastro).toEqual({
      ok: false,
      motivo: 'imóvel novo ("GRV-09") precisa de Título, Finalidade, Tipo, Cidade',
    });
  });

  const EXISTENTE: Imovel = {
    id: "p-1",
    codigo: "GRV-01",
    nome: "Casa com pátio",
    descricao: "Pátio com churrasqueira",
    preco_cents: 45_000_000,
    moeda: "BRL",
    fotos: ["org/p-1/capa.jpg"],
    finalidade: "venda",
    tipo: "casa",
    cidade: "Gravataí",
    bairro: "Centro",
    condominio_cents: null,
    quartos: 3,
    suites: 1,
    vagas: 2,
    area_m2: 120,
    link: null,
    status: "reservado",
    updated_at: "2026-12-01T10:00:00Z",
    campos: { "c-piscina": true, "c-andar": 2 },
  };

  it("imóvel que já existe: a planilha cobre só as colunas que trouxe, o resto fica como está", () => {
    const cadastro = cadastroDaLinha(
      { linha: 2, codigo: "GRV-01", dados: { codigo: "GRV-01", preco_cents: 42_000_000, campos: { "c-andar": 5 } } },
      EXISTENTE,
    );

    expect(cadastro).toEqual({
      ok: true,
      cadastro: {
        codigo: "GRV-01",
        nome: "Casa com pátio",
        descricao: "Pátio com churrasqueira",
        preco_cents: 42_000_000,
        finalidade: "venda",
        tipo: "casa",
        cidade: "Gravataí",
        bairro: "Centro",
        quartos: 3,
        suites: 1,
        vagas: 2,
        area_m2: 120,
        status: "reservado",
        campos: { "c-piscina": true, "c-andar": 5 },
      },
    });
  });

  it("imóvel que já existe: coluna presente com a célula vazia apaga o valor", () => {
    const cadastro = cadastroDaLinha(
      {
        linha: 2,
        codigo: "GRV-01",
        dados: { codigo: "GRV-01", bairro: null, descricao: null, campos: { "c-andar": null } },
      },
      EXISTENTE,
    );

    if (!cadastro.ok) throw new Error(cadastro.motivo);
    expect(cadastro.cadastro.bairro).toBeUndefined();
    expect(cadastro.cadastro.descricao).toBeUndefined();
    expect(cadastro.cadastro.campos).toEqual({ "c-piscina": true, "c-andar": null });
  });
});

describe("planilhaDosImoveis", () => {
  const CAMPOS_DA_ORG: CampoPersonalizado[] = [
    { id: "c-piscina", nome: "Piscina", tipo: "sim_nao", opcoes: null, usar_na_busca: true, posicao: 1 },
    { id: "c-andar", nome: "Andar", tipo: "numero", opcoes: null, usar_na_busca: false, posicao: 2 },
  ];
  const IMOVEL: Imovel = {
    id: "p-1",
    codigo: "GRV-01",
    nome: "Casa com pátio",
    descricao: "Pátio; churrasqueira, \"gourmet\"",
    preco_cents: 45_000_050,
    moeda: "BRL",
    fotos: [],
    finalidade: "venda_e_aluguel",
    tipo: "sala_comercial",
    cidade: "Gravataí",
    bairro: null,
    condominio_cents: 38_000,
    quartos: 3,
    suites: null,
    vagas: 2,
    area_m2: 84.5,
    link: "https://site.com/grv-01",
    status: "reservado",
    updated_at: "2026-12-01T10:00:00Z",
    campos: { "c-piscina": true, "c-andar": 2.5 },
  };

  async function lerDeVolta(csv: string, campos: CampoPersonalizado[]) {
    const lido = await parseImportFile(new TextEncoder().encode(csv).buffer as ArrayBuffer, "imoveis.csv");
    if (!lido.ok) throw new Error(lido.error);
    const planilha = lerPlanilhaDeImoveis(lido.sheet, campos);
    if ("erro" in planilha) throw new Error(planilha.erro);
    return planilha;
  }

  it("baixar e reenviar sem mexer devolve o mesmo imóvel, campos personalizados inclusive", async () => {
    const volta = await lerDeVolta(planilhaDosImoveis([IMOVEL], CAMPOS_DA_ORG), CAMPOS_DA_ORG);

    expect(volta.erros).toEqual([]);
    expect(volta.colunasIgnoradas).toEqual([]);
    expect(volta.imoveis).toHaveLength(1);
    const cadastro = cadastroDaLinha(volta.imoveis[0]!, IMOVEL);
    if (!cadastro.ok) throw new Error(cadastro.motivo);
    expect(cadastro.cadastro).toEqual({
      codigo: "GRV-01",
      nome: "Casa com pátio",
      descricao: "Pátio; churrasqueira, \"gourmet\"",
      preco_cents: 45_000_050,
      finalidade: "venda_e_aluguel",
      tipo: "sala_comercial",
      cidade: "Gravataí",
      condominio_cents: 38_000,
      quartos: 3,
      vagas: 2,
      area_m2: 84.5,
      link: "https://site.com/grv-01",
      status: "reservado",
      campos: { "c-piscina": true, "c-andar": 2.5 },
    });
  });

  it("célula que começa com = (ou +, -, @) sai neutralizada, e não vira fórmula no Excel", async () => {
    const malicioso: Imovel = {
      ...IMOVEL,
      nome: '=HYPERLINK("https://golpe.example","Clique")',
      descricao: "@SUM(1+1)",
      bairro: "+5511999999999 ligue",
    };
    const csv = planilhaDosImoveis([malicioso], CAMPOS_DA_ORG);

    expect(csv).not.toMatch(/(^|;|\n)"?=HYPERLINK/);
    const volta = await lerDeVolta(csv, CAMPOS_DA_ORG);
    expect(volta.imoveis[0]?.dados.nome).toBe(`'=HYPERLINK("https://golpe.example","Clique")`);
    expect(volta.imoveis[0]?.dados.descricao).toBe("'@SUM(1+1)");
    expect(volta.imoveis[0]?.dados.bairro).toBe("'+5511999999999 ligue");
  });

  it("sem imóveis, traz o cabeçalho e uma linha de exemplo que importa limpa como vem", async () => {
    const volta = await lerDeVolta(planilhaDosImoveis([], CAMPOS_DA_ORG), CAMPOS_DA_ORG);

    expect(volta.erros).toEqual([]);
    expect(volta.imoveis).toHaveLength(1);
    const cadastro = cadastroDaLinha(volta.imoveis[0]!, undefined);
    expect(cadastro.ok).toBe(true);
  });
});
