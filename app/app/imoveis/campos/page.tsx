import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { ROLE_RANK } from "@/lib/auth/types";
import { traduzir } from "@/lib/i18n/dicionario";
import { CAMPOS_BASE } from "@/lib/imoveis/campos";
import { contarUsoDosCampos, lerCampos } from "@/lib/imoveis/servidor";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { CaretLeft, Lock } from "@/lib/ui/icons";

import { CamposPersonalizados } from "./_campos";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Campos dos imóveis" };

/**
 * CAMPOS DOS IMÓVEIS (ticket M03) — só o gestor (`manager`+). O corretor volta
 * para a lista: a RLS de `imoveis_campos` recusa a escrita dele de qualquer
 * jeito, e uma tela que só dá erro não ajuda ninguém.
 *
 * Os campos-base aparecem fixos e sem ação: são colunas do imóvel, não linhas
 * de `imoveis_campos` — não há o que apagar.
 */
export default async function CamposPage() {
  const user = await requireAuth();
  const org = await resolveActiveOrg(user);
  if (!org) redirect("/app");
  if (!(await moduloLigado(createAdminClient(), "imobiliario"))) notFound();
  if (ROLE_RANK[org.role] < ROLE_RANK.manager) redirect("/app/imoveis");

  const t = (texto: string) => traduzir(texto, user.idioma);
  const supabase = await createClient();
  const lidos = await lerCampos(supabase, org.orgId);
  if (!lidos.ok) throw new Error(`Não consegui ler os campos (${lidos.codigo ?? "sem código"}).`);
  const uso = await contarUsoDosCampos(supabase, org.orgId, lidos.campos);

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
        <h1 className="mt-2 text-xl font-semibold">{t("Campos dos imóveis")}</h1>
        <p className="max-w-[65ch] text-sm text-text-muted">
          {t(
            "Crie os campos que a sua imobiliária usa além dos de sempre — piscina, andar, posição do sol. Eles aparecem no cadastro e na ficha de cada imóvel.",
          )}
        </p>
      </div>

      <CamposPersonalizados campos={lidos.campos} uso={uso} />

      <section aria-labelledby="titulo-campos-base" className="flex flex-col gap-3">
        <div>
          <h2 id="titulo-campos-base" className="text-base font-semibold">
            {t("Campos-base")}
          </h2>
          <p className="text-sm text-text-muted">
            {t("Fazem parte de todo imóvel e não podem ser apagados.")}
          </p>
        </div>
        <ul
          data-testid="campos-base"
          className="flex flex-wrap gap-2"
          aria-label={t("Campos-base")}
        >
          {CAMPOS_BASE.map((c) => (
            <li
              key={c.chave}
              className="inline-flex items-center gap-1.5 rounded-md border border-border bg-surface-elevated px-2.5 py-1 text-sm text-text-muted"
            >
              <Lock aria-hidden className="size-3.5" />
              {t(c.rotulo)}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
