/**
 * CAMPOS PERSONALIZADOS DE IMÓVEL (ticket M03) — o que a API aceita para criar
 * um campo, e como o valor de cada campo vai e volta entre a tela e a API.
 * Puro: sem banco, sem rede.
 *
 * O vocabulário e os limites são os mesmos dos CHECKs de `imoveis_campos` e
 * `imoveis_valores` (migration 9723): mudar um lado sem o outro faria a rota
 * aceitar o que o banco recusa.
 */
import { z } from "zod";

export const TIPOS_DE_CAMPO = ["sim_nao", "numero", "lista", "texto"] as const;
export type TipoDeCampo = (typeof TIPOS_DE_CAMPO)[number];

export const ROTULO_DO_TIPO_DE_CAMPO: Record<TipoDeCampo, string> = {
  sim_nao: "Sim ou não",
  numero: "Número",
  lista: "Lista de opções",
  texto: "Texto",
};

/** Teto de campos por imobiliária (a rota cobra; o formulário fica utilizável). */
export const TETO_DE_CAMPOS = 50;
export const TETO_DE_OPCOES = 50;
export const TETO_DO_TEXTO = 500;

/**
 * Os campos que todo imóvel tem (M02). São colunas, não linhas de
 * `imoveis_campos`: não há como apagá-los. A tela de campos os lista como
 * fixos, e um campo personalizado não pode ter o nome de um deles — a
 * importação por planilha (M04) casa a coluna pelo nome.
 */
export const CAMPOS_BASE: ReadonlyArray<{ chave: string; rotulo: string }> = [
  { chave: "nome", rotulo: "Título" },
  { chave: "finalidade", rotulo: "Finalidade" },
  { chave: "tipo", rotulo: "Tipo" },
  { chave: "cidade", rotulo: "Cidade" },
  { chave: "bairro", rotulo: "Bairro" },
  { chave: "preco_cents", rotulo: "Preço" },
  { chave: "condominio_cents", rotulo: "Condomínio" },
  { chave: "quartos", rotulo: "Quartos" },
  { chave: "suites", rotulo: "Suítes" },
  { chave: "vagas", rotulo: "Vagas" },
  { chave: "area_m2", rotulo: "Área" },
  { chave: "descricao", rotulo: "Descrição" },
  { chave: "link", rotulo: "Link do anúncio" },
  { chave: "codigo", rotulo: "Código" },
  { chave: "status", rotulo: "Situação" },
  { chave: "fotos", rotulo: "Fotos" },
];

/** Comparação de nomes: sem maiúscula, sem acento, sem espaço nas pontas. */
export function nomeComparavel(nome: string): string {
  return nome
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .trim()
    .toLowerCase();
}

const NOMES_DA_BASE = new Set(
  CAMPOS_BASE.flatMap((c) => [nomeComparavel(c.rotulo), nomeComparavel(c.chave)]),
);

export interface CampoPersonalizado {
  id: string;
  nome: string;
  tipo: TipoDeCampo;
  opcoes: string[] | null;
  usar_na_busca: boolean;
  posicao: number;
}

export type ValorDeCampo = boolean | number | string;

export const campoSchema = z
  .object({
    nome: z
      .string({ message: "Dê um nome ao campo." })
      .trim()
      .min(1, { message: "Dê um nome ao campo." })
      .max(60, { message: "Use até 60 caracteres no nome." }),
    tipo: z.enum(TIPOS_DE_CAMPO, { message: "Escolha o tipo do campo." }),
    opcoes: z
      .array(z.string({ message: "Opção vazia não vale." }).max(60, { message: "Use até 60 caracteres em cada opção." }), {
        message: "Escreva pelo menos uma opção.",
      })
      .max(TETO_DE_OPCOES, { message: "Use até 50 opções." })
      .optional(),
    usar_na_busca: z.boolean({ message: "Marque ou desmarque 'usar na busca'." }).default(false),
  })
  .superRefine((campo, ctx) => {
    if (NOMES_DA_BASE.has(nomeComparavel(campo.nome))) {
      ctx.addIssue({ code: "custom", path: ["nome"], message: "Esse nome já é de um campo-base." });
    }
    if (campo.tipo === "texto" && campo.usar_na_busca) {
      ctx.addIssue({
        code: "custom",
        path: ["usar_na_busca"],
        message: "Campo de texto não entra na busca.",
      });
    }
    if (campo.tipo !== "lista") return;
    const opcoes = (campo.opcoes ?? []).map((o) => o.trim());
    if (opcoes.length === 0) {
      ctx.addIssue({ code: "custom", path: ["opcoes"], message: "Escreva pelo menos uma opção." });
    } else if (opcoes.some((o) => o === "")) {
      ctx.addIssue({ code: "custom", path: ["opcoes"], message: "Opção vazia não vale." });
    } else if (new Set(opcoes.map(nomeComparavel)).size !== opcoes.length) {
      ctx.addIssue({ code: "custom", path: ["opcoes"], message: "Cada opção aparece uma vez só." });
    }
  })
  .transform(({ opcoes, ...campo }) =>
    campo.tipo === "lista" ? { ...campo, opcoes: (opcoes ?? []).map((o) => o.trim()) } : campo,
  );

export type CampoDoCadastro = z.infer<typeof campoSchema>;

/** Uma mensagem por campo do formulário — a primeira —, como `mensagensDoCadastro`. */
export function mensagensDoCampo(erro: z.ZodError): Record<string, string> {
  const saida: Record<string, string> = {};
  for (const issue of erro.issues) {
    const campo = String(issue.path[0] ?? "_");
    if (!(campo in saida)) saida[campo] = issue.message;
  }
  return saida;
}

/** Todas as mensagens que esta tela pode mostrar — conjunto fechado, para a tradução. */
export const MENSAGENS_DOS_CAMPOS = {
  "Dê um nome ao campo.": "Dê um nome ao campo.",
  "Use até 60 caracteres no nome.": "Use até 60 caracteres no nome.",
  "Escolha o tipo do campo.": "Escolha o tipo do campo.",
  "Opção vazia não vale.": "Opção vazia não vale.",
  "Use até 60 caracteres em cada opção.": "Use até 60 caracteres em cada opção.",
  "Escreva pelo menos uma opção.": "Escreva pelo menos uma opção.",
  "Use até 50 opções.": "Use até 50 opções.",
  "Marque ou desmarque 'usar na busca'.": "Marque ou desmarque 'usar na busca'.",
  "Esse nome já é de um campo-base.": "Esse nome já é de um campo-base.",
  "Campo de texto não entra na busca.": "Campo de texto não entra na busca.",
  "Cada opção aparece uma vez só.": "Cada opção aparece uma vez só.",
  "Já existe um campo com esse nome.": "Já existe um campo com esse nome.",
  "Use só números. Ex.: 12 ou 3,5": "Use só números. Ex.: 12 ou 3,5",
  "Escolha uma das opções.": "Escolha uma das opções.",
  "Use até 500 caracteres.": "Use até 500 caracteres.",
} as const;

export type MensagemDosCampos = keyof typeof MENSAGENS_DOS_CAMPOS;

export function ehMensagemDosCampos(texto: string): texto is MensagemDosCampos {
  return Object.prototype.hasOwnProperty.call(MENSAGENS_DOS_CAMPOS, texto);
}

/** O que a tela guarda enquanto a pessoa digita: caixa = booleano, o resto = texto. */
export type RascunhoDosCampos = Record<string, string | boolean>;

/** "" → ausente; "1.250,5" → 1250.5; lixo → NaN. */
function numeroDigitado(texto: string): number | null {
  const limpo = texto.trim().replace(/\./g, "").replace(",", ".");
  if (limpo === "") return null;
  return /^-?\d+(\.\d+)?$/.test(limpo) ? Number(limpo) : Number.NaN;
}

/**
 * O rascunho vira o `campos` do corpo da API: TODO campo entra, e vazio vira
 * `null` — a função do banco grava exatamente o que recebe, então um valor
 * apagado na tela some do banco. A chave do erro é `campo:<id>`.
 */
export function valoresDoRascunho(
  campos: readonly CampoPersonalizado[],
  rascunho: RascunhoDosCampos,
):
  | { ok: true; valores: Record<string, ValorDeCampo | null> }
  | { ok: false; erros: Record<string, string> } {
  const valores: Record<string, ValorDeCampo | null> = {};
  const erros: Record<string, string> = {};
  for (const campo of campos) {
    const bruto = rascunho[campo.id];
    if (campo.tipo === "sim_nao") {
      valores[campo.id] = bruto === true;
      continue;
    }
    const texto = typeof bruto === "string" ? bruto.trim() : "";
    if (texto === "") {
      valores[campo.id] = null;
      continue;
    }
    if (campo.tipo === "numero") {
      const n = numeroDigitado(texto);
      if (n === null || Number.isNaN(n)) erros[`campo:${campo.id}`] = "Use só números. Ex.: 12 ou 3,5";
      else valores[campo.id] = n;
    } else if (campo.tipo === "lista") {
      if (!(campo.opcoes ?? []).includes(texto)) erros[`campo:${campo.id}`] = "Escolha uma das opções.";
      else valores[campo.id] = texto;
    } else if (texto.length > TETO_DO_TEXTO) {
      erros[`campo:${campo.id}`] = "Use até 500 caracteres.";
    } else {
      valores[campo.id] = texto;
    }
  }
  return Object.keys(erros).length > 0 ? { ok: false, erros } : { ok: true, valores };
}

/** O gravado vira o rascunho da edição: número com vírgula, ausente = vazio. */
export function rascunhoDosValores(
  campos: readonly CampoPersonalizado[],
  valores: Readonly<Record<string, ValorDeCampo>>,
): RascunhoDosCampos {
  const saida: RascunhoDosCampos = {};
  for (const campo of campos) {
    const v = valores[campo.id];
    if (campo.tipo === "sim_nao") saida[campo.id] = v === true;
    else if (v === undefined) saida[campo.id] = "";
    else saida[campo.id] = typeof v === "number" ? String(v).replace(".", ",") : String(v);
  }
  return saida;
}

/** O valor na ficha do imóvel. Sim/Não saem em português; a tela passa por `t()`. */
export function textoDoValor(campo: CampoPersonalizado, valor: ValorDeCampo): string {
  if (campo.tipo === "sim_nao") return valor === true ? "Sim" : "Não";
  if (campo.tipo === "numero" && typeof valor === "number") return valor.toLocaleString("pt-BR");
  return String(valor);
}
