/**
 * A PLANILHA DE IMÓVEIS (ticket M04) — a matriz lida do CSV ou do XLSX
 * (`parseImportFile`, `lib/planilha/ler-arquivo.ts`) vira o que a rota grava.
 * Puro: sem banco, sem rede.
 *
 * ─── A planilha fala só das colunas que traz ────────────────────────────────
 *
 * `dados` leva SÓ as colunas presentes no cabeçalho. Coluna presente com a
 * célula vazia é "apagar" (`null`); coluna ausente não diz nada, e a rota deixa
 * o valor gravado como está. É o que permite mandar uma planilha só com
 * código e preço para mudar preço, sem zerar o bairro de ninguém.
 *
 * ─── O código é a identidade ────────────────────────────────────────────────
 *
 * Reenviar a mesma planilha ATUALIZA porque a rota casa a linha pelo código.
 * Sem código não há como saber se a linha é um imóvel novo ou um que já existe,
 * e por isso a linha sem código é recusada, nunca criada às cegas.
 */
import {
  CAMPOS_BASE,
  nomeComparavel,
  type CampoPersonalizado,
  type ValorDeCampo,
} from "@/lib/imoveis/campos";
import {
  FINALIDADES,
  ROTULO_DA_FINALIDADE,
  ROTULO_DO_STATUS,
  ROTULO_DO_TIPO,
  STATUS_DO_IMOVEL,
  TIPOS_DE_IMOVEL,
  imovelSchema,
  type Finalidade,
  type ImovelDoCadastro,
  type StatusDoImovel,
  type TipoDeImovel,
} from "@/lib/imoveis/cadastro";
import type { Imovel } from "@/lib/imoveis/servidor";
import { chaveDoCodigo } from "@/lib/catalogo/planilha";
import { neutralizarFormula } from "@/lib/csv/neutralizar-formula";
import type { SheetMatrix } from "@/lib/planilha/ler-arquivo";
import { precoParaCentavos } from "@/lib/schemas/produtos";

/**
 * As colunas-base que a planilha entende, pela chave do cadastro. `fotos` fica
 * de fora de propósito (decisão do dono do produto para o M04): a planilha
 * nunca mexe nas fotos gravadas, e a coluna cai no aviso de colunas não usadas.
 */
export const CHAVES_DA_PLANILHA = [
  "codigo",
  "nome",
  "finalidade",
  "tipo",
  "cidade",
  "bairro",
  "preco_cents",
  "condominio_cents",
  "quartos",
  "suites",
  "vagas",
  "area_m2",
  "descricao",
  "link",
  "status",
] as const;
type ChaveDaBase = (typeof CHAVES_DA_PLANILHA)[number];
const CHAVES_LIDAS: readonly string[] = CHAVES_DA_PLANILHA;

/** O cabeçalho que a tela usa (`CAMPOS_BASE`) e a própria chave casam a coluna. */
const COLUNA_DA_BASE = new Map<string, ChaveDaBase>(
  CAMPOS_BASE.filter((c) => CHAVES_LIDAS.includes(c.chave)).flatMap((c) => [
    [nomeComparavel(c.rotulo), c.chave as ChaveDaBase] as const,
    [nomeComparavel(c.chave), c.chave as ChaveDaBase] as const,
  ]),
);

/** O rótulo da tela ("Venda e aluguel") ou a chave ("venda_e_aluguel"). */
function deVocabulario<T extends string>(
  texto: string,
  chaves: readonly T[],
  rotulos: Record<T, string>,
): T | null {
  const alvo = nomeComparavel(texto);
  return chaves.find((k) => nomeComparavel(k) === alvo || nomeComparavel(rotulos[k]) === alvo) ?? null;
}

export interface DadosDaLinha {
  codigo?: string;
  nome?: string;
  finalidade?: Finalidade;
  tipo?: TipoDeImovel;
  cidade?: string;
  bairro?: string | null;
  preco_cents?: number;
  condominio_cents?: number | null;
  quartos?: number | null;
  suites?: number | null;
  vagas?: number | null;
  area_m2?: number | null;
  descricao?: string | null;
  link?: string | null;
  status?: StatusDoImovel;
  /** Só os campos cuja coluna veio, pelo id do campo; célula vazia = `null` (apaga). */
  campos?: Record<string, ValorDeCampo | null>;
}

export interface ImovelDaPlanilha {
  /** A linha como a pessoa a vê na planilha: 1 é o cabeçalho. */
  linha: number;
  codigo: string;
  dados: DadosDaLinha;
}

export interface ErroDaLinha {
  linha: number;
  motivo: string;
}

export interface LeituraDaPlanilha {
  imoveis: ImovelDaPlanilha[];
  erros: ErroDaLinha[];
  colunasIgnoradas: string[];
}

type Coluna = { base: ChaveDaBase } | { campo: CampoPersonalizado };

export function lerPlanilhaDeImoveis(
  planilha: SheetMatrix,
  campos: readonly CampoPersonalizado[],
): LeituraDaPlanilha | { erro: string } {
  // O campo personalizado não pode ter o nome de um campo-base (M03,
  // `campoSchema`), então as duas buscas nunca disputam a mesma coluna.
  const campoPeloNome = new Map(campos.map((c) => [nomeComparavel(c.nome), c]));
  const mapa = new Map<number, Coluna>();
  const colunasIgnoradas: string[] = [];
  planilha.headers.forEach((titulo, i) => {
    const alvo = nomeComparavel(titulo);
    const base = COLUNA_DA_BASE.get(alvo);
    const campo = campoPeloNome.get(alvo);
    if (base) mapa.set(i, { base });
    else if (campo) mapa.set(i, { campo });
    else if (titulo.trim() !== "") colunasIgnoradas.push(titulo.trim());
  });

  // Sem código não há identidade (ver o topo): dizer isso uma vez, antes das
  // linhas, evita um resultado com 300 erros iguais.
  if (![...mapa.values()].some((c) => "base" in c && c.base === "codigo")) {
    const encontradas = planilha.headers.map((h) => h.trim()).filter(Boolean);
    return {
      erro: `A planilha precisa de uma coluna Código. Encontrei: ${encontradas.join(", ") || "nenhuma coluna"}.`,
    };
  }

  const imoveis: ImovelDaPlanilha[] = [];
  const erros: ErroDaLinha[] = [];
  /** Código sem caixa → a primeira linha que o trouxe. "GRV-04" e "grv-04" são o mesmo imóvel. */
  const codigosVistos = new Map<string, number>();

  planilha.rows.forEach((celulas, i) => {
    const linha = planilha.rowNumbers?.[i] ?? i + 2;
    // Linha em branco no meio da planilha é o formato real, não um erro.
    if (celulas.every((c) => c.trim() === "")) return;
    const dados: DadosDaLinha = {};
    // A primeira coluna ilegível recusa a linha inteira: gravar metade do
    // imóvel deixaria um preço velho ao lado de um bairro novo, sem ninguém saber.
    for (const [idx, coluna] of mapa) {
      const texto = (celulas[idx] ?? "").trim();
      const motivo =
        "base" in coluna ? lerColuna(dados, coluna.base, texto) : lerCampo(dados, coluna.campo, texto);
      if (motivo) {
        erros.push({ linha, motivo });
        return;
      }
    }
    const codigo = dados.codigo ?? "";
    const anterior = codigosVistos.get(chaveDoCodigo(codigo));
    if (anterior !== undefined) {
      erros.push({ linha, motivo: `código repetido na planilha ("${codigo}") — já está na linha ${anterior}` });
      return;
    }
    codigosVistos.set(chaveDoCodigo(codigo), linha);
    imoveis.push({ linha, codigo, dados });
  });

  return { imoveis, erros, colunasIgnoradas };
}

const SIM = new Set(["sim", "s", "x", "1", "true"]);
const NAO = new Set(["nao", "n", "0", "false"]);

/** "1.250,5" → 1250.5; o que não é número → null. A mesma leitura da tela (M03). */
function numeroDaCelula(texto: string): number | null {
  const limpo = texto.replace(/\./g, "").replace(",", ".");
  return /^-?\d+(\.\d+)?$/.test(limpo) ? Number(limpo) : null;
}

/**
 * O valor do campo personalizado, com a régua da tela (`valoresDoRascunho`).
 * A opção da lista é gravada como o gestor a escreveu ("norte" → "Norte"): o
 * banco confere a opção pelo texto exato.
 */
function lerCampo(dados: DadosDaLinha, campo: CampoPersonalizado, texto: string): string | null {
  const valores = (dados.campos ??= {});
  if (texto === "") {
    // Sim/Não vazio é "não", como a caixa desmarcada na tela.
    valores[campo.id] = campo.tipo === "sim_nao" ? false : null;
    return null;
  }
  switch (campo.tipo) {
    case "sim_nao": {
      const alvo = nomeComparavel(texto);
      if (SIM.has(alvo)) valores[campo.id] = true;
      else if (NAO.has(alvo)) valores[campo.id] = false;
      else return `${campo.nome}: "${texto}" não é Sim nem Não`;
      return null;
    }
    case "numero": {
      const n = numeroDaCelula(texto);
      if (n === null) return `${campo.nome}: "${texto}" não é número. Ex.: 12 ou 3,5`;
      valores[campo.id] = n;
      return null;
    }
    case "lista": {
      const opcoes = campo.opcoes ?? [];
      const opcao = opcoes.find((o) => nomeComparavel(o) === nomeComparavel(texto));
      if (!opcao) return `${campo.nome}: "${texto}" não é uma das opções (${opcoes.join(", ")})`;
      valores[campo.id] = opcao;
      return null;
    }
    case "texto":
      valores[campo.id] = texto;
      return null;
  }
}

/** Grava a coluna em `dados`, ou devolve o motivo da recusa da linha. */
function lerColuna(dados: DadosDaLinha, chave: ChaveDaBase, texto: string): string | null {
  switch (chave) {
    case "codigo":
      if (texto === "") {
        return "sem código — é ele que faz reenviar a planilha atualizar o imóvel em vez de duplicar";
      }
      if (texto.length > 60) return "código com mais de 60 caracteres";
      dados.codigo = texto;
      return null;
    case "nome":
      if (texto === "") return "sem título";
      if (texto.length > 200) return "título com mais de 200 caracteres";
      dados.nome = texto.replace(/\s+/g, " ");
      return null;
    case "cidade":
      if (texto === "") return "sem cidade";
      if (texto.length > 120) return "cidade com mais de 120 caracteres";
      dados.cidade = texto;
      return null;
    case "bairro":
      if (texto.length > 120) return "bairro com mais de 120 caracteres";
      dados.bairro = texto === "" ? null : texto;
      return null;
    case "finalidade": {
      const finalidade = deVocabulario(texto, FINALIDADES, ROTULO_DA_FINALIDADE);
      if (!finalidade) {
        return `finalidade não reconhecida ("${texto}") — use: ${FINALIDADES.map((f) => ROTULO_DA_FINALIDADE[f]).join(", ")}`;
      }
      dados.finalidade = finalidade;
      return null;
    }
    case "tipo": {
      const tipo = deVocabulario(texto, TIPOS_DE_IMOVEL, ROTULO_DO_TIPO);
      if (!tipo) {
        return `tipo não reconhecido ("${texto}") — use: ${TIPOS_DE_IMOVEL.map((t) => ROTULO_DO_TIPO[t]).join(", ")}`;
      }
      dados.tipo = tipo;
      return null;
    }
    case "preco_cents": {
      const centavos = precoParaCentavos(texto);
      // O valor cru vai na mensagem: quem corrige precisa achar a célula.
      if (centavos === null) return `preço não reconhecido ("${texto}") — escreva assim: 450.000,00`;
      dados.preco_cents = centavos;
      return null;
    }
    case "condominio_cents": {
      if (texto === "") {
        dados.condominio_cents = null;
        return null;
      }
      const centavos = precoParaCentavos(texto);
      if (centavos === null) return `condomínio não reconhecido ("${texto}") — escreva assim: 380,00`;
      dados.condominio_cents = centavos;
      return null;
    }
    case "quartos":
    case "suites":
    case "vagas": {
      if (texto === "") {
        dados[chave] = null;
        return null;
      }
      const n = /^\d{1,2}$/.test(texto) ? Number(texto) : null;
      if (n === null) return `${ROTULO_DA_COLUNA[chave]}: "${texto}" — use um número de 0 a 99`;
      dados[chave] = n;
      return null;
    }
    case "area_m2": {
      if (texto === "") {
        dados.area_m2 = null;
        return null;
      }
      const n = numeroDaCelula(texto.replace(/\s*m(²|2)$/i, ""));
      // O mesmo teto do cadastro (`imovelSchema`).
      if (n === null || n <= 0 || n > 99_999_999) {
        return `Área: "${texto}" — use um número maior que zero, em m²`;
      }
      dados.area_m2 = n;
      return null;
    }
    case "descricao":
      if (texto.length > 5000) return "descrição com mais de 5.000 caracteres";
      dados.descricao = texto === "" ? null : texto;
      return null;
    case "link":
      if (texto === "") {
        dados.link = null;
        return null;
      }
      if (!/^https?:\/\//i.test(texto) || texto.length > 2000) {
        return `link não reconhecido ("${texto}") — comece com http:// ou https://`;
      }
      dados.link = texto;
      return null;
    case "status": {
      // Célula vazia não fala da situação: o imóvel novo nasce disponível e o que
      // já existe fica como está (a rota decide).
      if (texto === "") return null;
      const status = deVocabulario(texto, STATUS_DO_IMOVEL, ROTULO_DO_STATUS);
      if (!status) {
        return `situação não reconhecida ("${texto}") — use: ${STATUS_DO_IMOVEL.map((s) => ROTULO_DO_STATUS[s]).join(", ")}`;
      }
      dados.status = status;
      return null;
    }
  }
}

const ROTULO_DA_COLUNA: Record<string, string> = Object.fromEntries(CAMPOS_BASE.map((c) => [c.chave, c.rotulo]));

/** O que todo imóvel novo precisa ter, na ordem da tela (`CAMPOS_BASE`). */
const OBRIGATORIOS_DO_NOVO = ["nome", "finalidade", "tipo", "cidade", "preco_cents"] as const;

/**
 * A linha da planilha vira o cadastro que `fn_imobiliario_salvar` grava.
 *
 * ⚠️ A função do banco REGRAVA o imóvel inteiro na edição: descrição, bairro e
 * todos os campos personalizados (apaga os valores e grava só os recebidos).
 * Por isso, para o imóvel que já existe, o ponto de partida é o que está
 * gravado, e a planilha só cobre as colunas que trouxe — sem isso, a planilha
 * "código + preço" apagaria o resto do imóvel.
 */
export function cadastroDaLinha(
  linha: ImovelDaPlanilha,
  existente: Imovel | undefined,
): { ok: true; cadastro: ImovelDoCadastro } | { ok: false; motivo: string } {
  const { campos: camposDaLinha, ...dados } = linha.dados;

  if (!existente) {
    const faltando = OBRIGATORIOS_DO_NOVO.filter((k) => dados[k] === undefined || dados[k] === null);
    if (faltando.length > 0) {
      return {
        ok: false,
        motivo: `imóvel novo ("${linha.codigo}") precisa de ${faltando.map((k) => ROTULO_DA_COLUNA[k]).join(", ")}`,
      };
    }
  }

  const base: Record<string, unknown> = existente
    ? {
        codigo: existente.codigo,
        nome: existente.nome,
        descricao: existente.descricao,
        preco_cents: existente.preco_cents,
        finalidade: existente.finalidade,
        tipo: existente.tipo,
        cidade: existente.cidade,
        bairro: existente.bairro,
        condominio_cents: existente.condominio_cents,
        quartos: existente.quartos,
        suites: existente.suites,
        vagas: existente.vagas,
        area_m2: existente.area_m2,
        link: existente.link,
        status: existente.status,
      }
    : {};
  const juntos: Record<string, unknown> = { ...base, ...dados };
  // `null` é "apagar": no cadastro, campo opcional apagado é campo ausente.
  for (const [k, v] of Object.entries(juntos)) if (v === null) delete juntos[k];
  const campos = { ...(existente?.campos ?? {}), ...(camposDaLinha ?? {}) };
  if (Object.keys(campos).length > 0) juntos.campos = campos;

  // A régua final é a do cadastro pela tela: o que ela recusaria, a planilha também.
  const lido = imovelSchema.safeParse(juntos);
  if (!lido.success) return { ok: false, motivo: lido.error.issues[0]?.message ?? "Confira o imóvel." };
  return { ok: true, cadastro: lido.data };
}

/** Centavos no formato que a leitura entende e o Excel em português mostra: 450.000,50. */
function reais(centavos: number): string {
  const inteiros = Math.floor(centavos / 100).toLocaleString("pt-BR");
  return `${inteiros},${String(centavos % 100).padStart(2, "0")}`;
}

/** Número com vírgula decimal, sem separador de milhar (a leitura apaga o ponto). */
function numeroDaPlanilha(n: number): string {
  return String(n).replace(".", ",");
}

/**
 * Uma célula do CSV. Texto que veio de pessoa passa por `neutralizarFormula`:
 * a planilha baixada é aberta no Excel de quem administra, e um título que
 * começa com `=` não pode virar fórmula lá.
 */
function celula(texto: string, deFora: boolean): string {
  const seguro = deFora ? neutralizarFormula(texto) : texto;
  return /[;"\r\n]/.test(seguro) || seguro !== seguro.trim() ? `"${seguro.replace(/"/g, '""')}"` : seguro;
}

function valorDoCampoNaPlanilha(campo: CampoPersonalizado, valor: ValorDeCampo | undefined): string {
  if (campo.tipo === "sim_nao") return valor === true ? "Sim" : "Não";
  if (valor === undefined) return "";
  return typeof valor === "number" ? numeroDaPlanilha(valor) : String(valor);
}

/** A linha de exemplo da planilha vazia: fictícia, e completa o bastante para importar. */
const EXEMPLO: Imovel = {
  id: "",
  codigo: "EXEMPLO-01",
  nome: "Casa com 3 quartos e pátio",
  descricao: "Troque esta linha pelos seus imóveis.",
  preco_cents: 45_000_000,
  moeda: "BRL",
  fotos: [],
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
  status: "disponivel",
  updated_at: "",
  campos: {},
};

/**
 * A planilha que o gestor baixa: os imóveis de hoje, uma coluna por campo
 * personalizado, no formato que `lerPlanilhaDeImoveis` lê de volta. Editar um
 * preço e reenviar é o gesto que o ticket pede. Sem imóveis, vai o cabeçalho e
 * uma linha de exemplo, que importa limpa como vem.
 *
 * Separador `;` porque é o que o Excel em português abre em colunas; o BOM faz
 * o acento chegar inteiro.
 */
export function planilhaDosImoveis(
  imoveis: readonly Imovel[],
  campos: readonly CampoPersonalizado[],
): string {
  const cabecalho = [
    ...CHAVES_DA_PLANILHA.map((k) => ROTULO_DA_COLUNA[k] ?? k),
    ...campos.map((c) => c.nome),
  ].map((h) => celula(h, true));

  const linhas = (imoveis.length > 0 ? imoveis : [EXEMPLO]).map((i) => {
    const base: Record<ChaveDaBase, [string, boolean]> = {
      codigo: [i.codigo, true],
      nome: [i.nome, true],
      finalidade: [ROTULO_DA_FINALIDADE[i.finalidade], false],
      tipo: [ROTULO_DO_TIPO[i.tipo], false],
      cidade: [i.cidade, true],
      bairro: [i.bairro ?? "", true],
      preco_cents: [reais(i.preco_cents), false],
      condominio_cents: [i.condominio_cents === null ? "" : reais(i.condominio_cents), false],
      quartos: [i.quartos === null ? "" : String(i.quartos), false],
      suites: [i.suites === null ? "" : String(i.suites), false],
      vagas: [i.vagas === null ? "" : String(i.vagas), false],
      area_m2: [i.area_m2 === null ? "" : numeroDaPlanilha(i.area_m2), false],
      descricao: [i.descricao ?? "", true],
      link: [i.link ?? "", true],
      status: [ROTULO_DO_STATUS[i.status], false],
    };
    return [
      ...CHAVES_DA_PLANILHA.map((k) => celula(...base[k])),
      ...campos.map((c) => celula(valorDoCampoNaPlanilha(c, i.campos[c.id]), c.tipo === "texto" || c.tipo === "lista")),
    ];
  });

  return `\uFEFF${[cabecalho, ...linhas].map((l) => l.join(";")).join("\r\n")}\r\n`;
}

/**
 * "9 novos · 2 atualizados · 1 com erro" — a mesma frase no resultado do envio
 * e na lista das últimas importações. Erro zero não aparece: a frase diz o que
 * aconteceu, não o que deixou de acontecer.
 */
export function numerosDaImportacao(
  r: { criados: number; atualizados: number; com_erro: number },
  t: (texto: string) => string = (texto) => texto,
): string {
  const partes = [
    `${r.criados} ${t(r.criados === 1 ? "novo" : "novos")}`,
    `${r.atualizados} ${t(r.atualizados === 1 ? "atualizado" : "atualizados")}`,
  ];
  if (r.com_erro > 0) partes.push(`${r.com_erro} ${t("com erro")}`);
  return partes.join(" · ");
}
