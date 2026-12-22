import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { ROLE_RANK } from "@/lib/auth/types";
import { tagDeIdioma } from "@/lib/i18n/datas";
import { traduzir } from "@/lib/i18n/dicionario";
import { lerUltimasImportacoes } from "@/lib/imoveis/importacao";
import { numerosDaImportacao } from "@/lib/imoveis/planilha";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { CaretLeft } from "@/lib/ui/icons";

import { PlanilhaDeImoveis } from "./_envio";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Planilha de imóveis" };

/**
 * PLANILHA DE IMÓVEIS (ticket M04) — só o gestor (`manager`+). O corretor volta
 * para a lista: a rota recusa a importação dele de qualquer jeito, e uma tela
 * que só dá erro não ajuda ninguém (o mesmo de `campos/page.tsx`).
 *
 * Baixar e enviar vivem no componente de cliente; a lista das últimas
 * importações é lida aqui, pela sessão (RLS de `imoveis_importacoes`).
 */
export default async function PlanilhaPage() {
  const user = await requireAuth();
  const org = await resolveActiveOrg(user);
  if (!org) redirect("/app");
  const admin = createAdminClient();
  if (!(await moduloLigado(admin, "imobiliario"))) notFound();
  if (ROLE_RANK[org.role] < ROLE_RANK.manager) redirect("/app/imoveis");

  const t = (texto: string) => traduzir(texto, user.idioma);
  const lidas = await lerUltimasImportacoes(await createClient(), admin, org.orgId);
  if (!lidas.ok) throw new Error("Não consegui ler as últimas importações.");

  const quando = new Intl.DateTimeFormat(tagDeIdioma(user.idioma), {
    dateStyle: "short",
    timeStyle: "short",
    timeZone: "America/Sao_Paulo",
  });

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
        <h1 className="mt-2 text-xl font-semibold">{t("Planilha de imóveis")}</h1>
        <p className="max-w-[65ch] text-sm text-text-muted">
          {t(
            "Cadastre ou atualize muitos imóveis de uma vez. Baixe a planilha, edite no Excel ou no Google Planilhas e envie de volta: o código de cada linha diz qual imóvel atualizar, e um código novo cadastra um imóvel.",
          )}
        </p>
      </div>

      <PlanilhaDeImoveis />

      <section aria-labelledby="titulo-ultimas" className="flex flex-col gap-3">
        <h2 id="titulo-ultimas" className="text-base font-semibold">
          {t("Últimas importações")}
        </h2>
        {lidas.importacoes.length === 0 ? (
          <p className="text-sm text-text-muted">{t("Nenhuma planilha enviada ainda.")}</p>
        ) : (
          <div className="overflow-x-auto rounded-lg border border-border">
            <table aria-labelledby="titulo-ultimas" className="w-full min-w-[34rem] text-left text-sm">
              <thead className="border-b border-border text-xs text-text-muted">
                <tr>
                  <th scope="col" className="px-4 py-2 font-medium">{t("Quando")}</th>
                  <th scope="col" className="px-4 py-2 font-medium">{t("Quem enviou")}</th>
                  <th scope="col" className="px-4 py-2 font-medium">{t("Arquivo")}</th>
                  <th scope="col" className="px-4 py-2 font-medium">{t("Resultado")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {lidas.importacoes.map((i) => (
                  <tr key={i.id}>
                    <td className="whitespace-nowrap px-4 py-2.5 tabular-nums text-text-muted">
                      {quando.format(new Date(i.created_at))}
                    </td>
                    <td className="px-4 py-2.5">{i.enviado_por ?? t("Sem nome")}</td>
                    <td className="max-w-[14rem] px-4 py-2.5 break-all text-text-muted">{i.arquivo}</td>
                    <td className="px-4 py-2.5 tabular-nums">{numerosDaImportacao(i, t)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
