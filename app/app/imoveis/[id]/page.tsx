import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { Badge } from "@/components/ui/badge";
import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { traduzir } from "@/lib/i18n/dicionario";
import { ROTULO_DA_FINALIDADE, ROTULO_DO_STATUS, ROTULO_DO_TIPO } from "@/lib/imoveis/cadastro";
import { UUID } from "@/lib/imoveis/portao";
import { rascunhoDoImovel } from "@/lib/imoveis/rascunho";
import { textoDoValor, type CampoPersonalizado } from "@/lib/imoveis/campos";
import {
  assinarFotos,
  cadastroLiberado,
  lerCampos,
  lerImoveis,
  type Imovel,
} from "@/lib/imoveis/servidor";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { formatCents } from "@/lib/money";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { CaretLeft } from "@/lib/ui/icons";

import { FormularioDoImovel } from "../_formulario";
import { FotosDoImovel } from "../_fotos";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Imóvel" };

/**
 * UM IMÓVEL (M02): fotos e edição para quem pode cadastrar; para os demais, a
 * ficha só de leitura — o corretor consulta durante o atendimento.
 */
export default async function ImovelPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireAuth();
  const org = await resolveActiveOrg(user);
  if (!org) redirect("/app");
  if (!(await moduloLigado(createAdminClient(), "imobiliario"))) notFound();
  const { id } = await params;
  if (!UUID.test(id)) notFound();

  const supabase = await createClient();
  const lidos = await lerImoveis(supabase, org.orgId, id);
  if (!lidos.ok) throw new Error(`Não consegui ler o imóvel (${lidos.codigo ?? "sem código"}).`);
  const imovel = lidos.imoveis[0];
  if (!imovel) notFound();
  const lidosOsCampos = await lerCampos(supabase, org.orgId);
  if (!lidosOsCampos.ok) {
    throw new Error(`Não consegui ler os campos (${lidosOsCampos.codigo ?? "sem código"}).`);
  }
  const campos = lidosOsCampos.campos;

  const t = (texto: string) => traduzir(texto, user.idioma);
  const podeEditar = await cadastroLiberado(org.orgId, user.id);
  const urls = await assinarFotos(org.orgId, [imovel]);

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-8">
      <div>
        <Link
          href="/app/imoveis"
          className="inline-flex items-center gap-1 text-sm text-text-muted hover:text-text"
        >
          <CaretLeft aria-hidden className="size-3.5" />
          {t("Imóveis")}
        </Link>
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
          <h1 className="text-xl font-semibold">{imovel.nome}</h1>
          <Badge variant={imovel.status === "disponivel" ? "success" : "neutral"}>
            {t(ROTULO_DO_STATUS[imovel.status])}
          </Badge>
        </div>
        <p className="text-sm text-text-muted">
          <span className="tabular-nums">{formatCents(imovel.preco_cents, imovel.moeda)}</span>
          {" · "}
          {[
            t(ROTULO_DO_TIPO[imovel.tipo]),
            t(ROTULO_DA_FINALIDADE[imovel.finalidade]),
            imovel.cidade,
          ].join(" · ")}
          {" · "}
          {t("código")} {imovel.codigo}
        </p>
        {imovel.status !== "disponivel" ? (
          <p className="mt-2 text-sm text-text-muted">
            {t("Fora da situação Disponível, o atendente de IA não oferece este imóvel.")}
          </p>
        ) : null}
      </div>

      {podeEditar ? (
        <>
          <FotosDoImovel id={imovel.id} nome={imovel.nome} fotos={imovel.fotos} urls={urls} />
          <div className="border-t pt-8">
            <FormularioDoImovel
              id={imovel.id}
              inicial={rascunhoDoImovel(imovel)}
              campos={campos}
            />
          </div>
        </>
      ) : (
        <FichaDoImovel imovel={imovel} campos={campos} urls={urls} t={t} />
      )}
    </div>
  );
}

function FichaDoImovel({
  imovel,
  campos,
  urls,
  t,
}: {
  imovel: Imovel;
  campos: readonly CampoPersonalizado[];
  urls: Record<string, string>;
  t: (texto: string) => string;
}) {
  // M03: os campos personalizados preenchidos, na ordem do gestor. "Sim"/"Não"
  // passam pela tradução; número, opção e texto saem como foram gravados.
  const personalizados = campos.flatMap((c) => {
    const valor = imovel.campos[c.id];
    if (valor === undefined) return [];
    const texto = c.tipo === "sim_nao" ? t(valor === true ? "Sim" : "Não") : textoDoValor(c, valor);
    return [[c.nome, texto] as const];
  });
  const linhas: Array<[string, string | null]> = [
    [t("Bairro"), imovel.bairro],
    [t("Quartos"), imovel.quartos === null ? null : String(imovel.quartos)],
    [t("Suítes"), imovel.suites === null ? null : String(imovel.suites)],
    [t("Vagas"), imovel.vagas === null ? null : String(imovel.vagas)],
    [t("Área"), imovel.area_m2 === null ? null : `${imovel.area_m2.toLocaleString("pt-BR")} m²`],
    [
      t("Condomínio"),
      imovel.condominio_cents === null ? null : formatCents(imovel.condominio_cents, imovel.moeda),
    ],
  ];
  return (
    <div className="flex flex-col gap-6">
      {imovel.fotos.length > 0 ? (
        <ol className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          {imovel.fotos.map((c, i) =>
            urls[c] ? (
              <li key={c}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={urls[c]}
                  alt={`${imovel.nome} — ${t("foto")} ${i + 1}`}
                  className="aspect-[4/3] w-full rounded-lg object-cover"
                />
              </li>
            ) : null,
          )}
        </ol>
      ) : null}
      <dl className="grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-3">
        {linhas
          .filter(([, v]) => v !== null)
          .map(([rotulo, valor]) => (
            <div key={rotulo}>
              <dt className="text-xs text-text-muted">{rotulo}</dt>
              <dd className="text-sm tabular-nums">{valor}</dd>
            </div>
          ))}
        {personalizados.map(([rotulo, valor]) => (
          <div key={`campo-${rotulo}`} data-testid="valor-personalizado">
            <dt className="text-xs text-text-muted">{rotulo}</dt>
            <dd className="text-sm">{valor}</dd>
          </div>
        ))}
      </dl>
      {imovel.descricao ? (
        <p className="max-w-[70ch] text-sm whitespace-pre-line">{imovel.descricao}</p>
      ) : null}
      {imovel.link ? (
        <a
          href={imovel.link}
          target="_blank"
          rel="noreferrer"
          className="text-sm text-accent underline underline-offset-4"
        >
          {t("Abrir o anúncio")}
        </a>
      ) : null}
    </div>
  );
}
