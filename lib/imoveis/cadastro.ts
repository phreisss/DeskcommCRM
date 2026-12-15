/**
 * O CADASTRO DE IMÓVEL — o que a API aceita e as mensagens que a tela mostra
 * (ticket M02). Puro: sem banco, sem rede.
 *
 * O vocabulário é o mesmo dos CHECKs de `imoveis_detalhes` (migration 9718):
 * mudar um lado sem o outro faria a rota aceitar o que o banco recusa.
 *
 * Dinheiro entra em CENTAVOS inteiros (`preco_cents`, `condominio_cents`) — a
 * tela converte o que a pessoa digitou em reais com `parseReaisToCents`
 * (`lib/money.ts`) antes de enviar.
 */
import { z } from "zod";

export const FINALIDADES = ["venda", "aluguel", "venda_e_aluguel"] as const;
export const TIPOS_DE_IMOVEL = [
  "casa",
  "apartamento",
  "cobertura",
  "kitnet",
  "terreno",
  "chacara",
  "sala_comercial",
  "loja",
  "galpao",
  "outro",
] as const;
export const STATUS_DO_IMOVEL = ["disponivel", "reservado", "vendido", "alugado", "inativo"] as const;

export type Finalidade = (typeof FINALIDADES)[number];
export type TipoDeImovel = (typeof TIPOS_DE_IMOVEL)[number];
export type StatusDoImovel = (typeof STATUS_DO_IMOVEL)[number];

export const ROTULO_DA_FINALIDADE: Record<Finalidade, string> = {
  venda: "Venda",
  aluguel: "Aluguel",
  venda_e_aluguel: "Venda e aluguel",
};
export const ROTULO_DO_TIPO: Record<TipoDeImovel, string> = {
  casa: "Casa",
  apartamento: "Apartamento",
  cobertura: "Cobertura",
  kitnet: "Kitnet",
  terreno: "Terreno",
  chacara: "Chácara",
  sala_comercial: "Sala comercial",
  loja: "Loja",
  galpao: "Galpão",
  outro: "Outro",
};
export const ROTULO_DO_STATUS: Record<StatusDoImovel, string> = {
  disponivel: "Disponível",
  reservado: "Reservado",
  vendido: "Vendido",
  alugado: "Alugado",
  inativo: "Inativo",
};

/** Texto opcional: espaço em branco conta como "não informado". */
const vazioViraAusente = (v: unknown) => (typeof v === "string" && v.trim() === "" ? undefined : v);
/** Número opcional: `null` (campo apagado na tela) conta como "não informado". */
const nuloViraAusente = (v: unknown) => (v === null ? undefined : v);

const contagem = z.preprocess(
  nuloViraAusente,
  z
    .number({ message: "Use um número de 0 a 99." })
    .int({ message: "Use um número de 0 a 99." })
    .min(0, { message: "Use um número de 0 a 99." })
    .max(99, { message: "Use um número de 0 a 99." })
    .optional(),
);

export const imovelSchema = z.object({
  nome: z
    .string({ message: "Informe o título do imóvel." })
    .trim()
    .min(1, { message: "Informe o título do imóvel." })
    .max(200, { message: "Use até 200 caracteres no título." }),
  descricao: z.preprocess(
    vazioViraAusente,
    z.string().trim().max(5000, { message: "Use até 5.000 caracteres na descrição." }).optional(),
  ),
  codigo: z.preprocess(
    vazioViraAusente,
    z.string().trim().max(60, { message: "Use até 60 caracteres no código." }).optional(),
  ),
  preco_cents: z
    .number({ message: "Informe o preço." })
    .int({ message: "Informe o preço em centavos inteiros." })
    .min(0, { message: "O preço não pode ser negativo." }),
  finalidade: z.enum(FINALIDADES, { message: "Escolha se é venda, aluguel ou os dois." }),
  tipo: z.enum(TIPOS_DE_IMOVEL, { message: "Escolha o tipo do imóvel." }),
  cidade: z
    .string({ message: "Informe a cidade." })
    .trim()
    .min(1, { message: "Informe a cidade." })
    .max(120, { message: "Use até 120 caracteres na cidade." }),
  bairro: z.preprocess(
    vazioViraAusente,
    z.string().trim().max(120, { message: "Use até 120 caracteres no bairro." }).optional(),
  ),
  condominio_cents: z.preprocess(
    nuloViraAusente,
    z
      .number({ message: "Informe o condomínio em centavos." })
      .int({ message: "Informe o condomínio em centavos inteiros." })
      .min(0, { message: "O condomínio não pode ser negativo." })
      .optional(),
  ),
  quartos: contagem,
  suites: contagem,
  vagas: contagem,
  area_m2: z.preprocess(
    nuloViraAusente,
    z
      .number({ message: "A área precisa ser maior que zero." })
      .positive({ message: "A área precisa ser maior que zero." })
      .max(99_999_999, { message: "Confira a área: o número está grande demais." })
      .optional(),
  ),
  link: z.preprocess(
    vazioViraAusente,
    z
      .string()
      .trim()
      .max(2000, { message: "Use um link de até 2.000 caracteres." })
      .regex(/^https?:\/\//i, { message: "O link precisa começar com http:// ou https://." })
      .optional(),
  ),
  status: z.enum(STATUS_DO_IMOVEL, { message: "Escolha a situação do imóvel." }).default("disponivel"),
  /**
   * M03: o valor de cada campo personalizado, pelo id do campo. O tipo e as
   * opções de cada campo são conferidos pelo BANCO (a rota não lê os campos):
   * sem a chave, os valores gravados ficam como estão.
   */
  campos: z
    .record(
      z.string(),
      z.union([z.boolean(), z.number().finite(), z.string().max(500), z.null()]),
      { message: "Confira os campos personalizados." },
    )
    .optional(),
});

export type ImovelDoCadastro = z.infer<typeof imovelSchema>;

/**
 * Todas as mensagens que o cadastro pode devolver, num conjunto FECHADO: a tela
 * traduz por esta tabela (`t(MENSAGENS_DO_CADASTRO[msg])`), e o verificador de
 * espanhol cobra a tradução de cada valor. Mensagem nova no schema sem linha
 * aqui é pega por `lib/imoveis/cadastro.test.ts`.
 */
export const MENSAGENS_DO_CADASTRO = {
  "Informe o título do imóvel.": "Informe o título do imóvel.",
  "Use até 200 caracteres no título.": "Use até 200 caracteres no título.",
  "Use até 5.000 caracteres na descrição.": "Use até 5.000 caracteres na descrição.",
  "Use até 60 caracteres no código.": "Use até 60 caracteres no código.",
  "Informe o preço.": "Informe o preço.",
  "Informe o preço em centavos inteiros.": "Informe o preço em centavos inteiros.",
  "O preço não pode ser negativo.": "O preço não pode ser negativo.",
  "Escolha se é venda, aluguel ou os dois.": "Escolha se é venda, aluguel ou os dois.",
  "Escolha o tipo do imóvel.": "Escolha o tipo do imóvel.",
  "Informe a cidade.": "Informe a cidade.",
  "Use até 120 caracteres na cidade.": "Use até 120 caracteres na cidade.",
  "Use até 120 caracteres no bairro.": "Use até 120 caracteres no bairro.",
  "Informe o condomínio em centavos.": "Informe o condomínio em centavos.",
  "Informe o condomínio em centavos inteiros.": "Informe o condomínio em centavos inteiros.",
  "O condomínio não pode ser negativo.": "O condomínio não pode ser negativo.",
  "Use um número de 0 a 99.": "Use um número de 0 a 99.",
  "A área precisa ser maior que zero.": "A área precisa ser maior que zero.",
  "Confira a área: o número está grande demais.": "Confira a área: o número está grande demais.",
  "Use um link de até 2.000 caracteres.": "Use um link de até 2.000 caracteres.",
  "O link precisa começar com http:// ou https://.": "O link precisa começar com http:// ou https://.",
  "Escolha a situação do imóvel.": "Escolha a situação do imóvel.",
  "Escreva o preço assim: 450.000,00": "Escreva o preço assim: 450.000,00",
  "Escreva o condomínio assim: 380,00": "Escreva o condomínio assim: 380,00",
  "Já existe um imóvel ou produto com esse código.": "Já existe um imóvel ou produto com esse código.",
  "Confira os campos personalizados.": "Confira os campos personalizados.",
} as const;

export type MensagemDoCadastro = keyof typeof MENSAGENS_DO_CADASTRO;

export function ehMensagemDoCadastro(texto: string): texto is MensagemDoCadastro {
  return Object.prototype.hasOwnProperty.call(MENSAGENS_DO_CADASTRO, texto);
}

/**
 * Uma mensagem por campo — a primeira que o campo recebeu —, pronta para a tela
 * pôr embaixo do campo. A rota devolve isto em `error.details`.
 */
export function mensagensDoCadastro(erro: z.ZodError): Record<string, string> {
  const saida: Record<string, string> = {};
  for (const issue of erro.issues) {
    const campo = String(issue.path[0] ?? "_");
    if (!(campo in saida)) saida[campo] = issue.message;
  }
  return saida;
}
