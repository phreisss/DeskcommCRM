"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import { showApiError } from "@/components/feedback/ApiErrorToast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/types";
import {
  ehMensagemDoCadastro,
  FINALIDADES,
  MENSAGENS_DO_CADASTRO,
  ROTULO_DA_FINALIDADE,
  ROTULO_DO_STATUS,
  ROTULO_DO_TIPO,
  STATUS_DO_IMOVEL,
  TIPOS_DE_IMOVEL,
} from "@/lib/imoveis/cadastro";
import { corpoDoRascunho, RASCUNHO_VAZIO, type RascunhoDoImovel } from "@/lib/imoveis/rascunho";

/** O `<select>` nativo com a cara do `Input`: no celular abre o seletor do sistema. */
export const CLASSE_DO_SELECT =
  "flex h-10 min-h-11 w-full rounded-sm border border-input bg-bg px-3 py-2 text-sm text-text focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden disabled:opacity-50 lg:min-h-0";

/** Em qual campo do rascunho cai a mensagem que veio com o nome do campo da API. */
const CAMPO_DA_API: Record<string, keyof RascunhoDoImovel> = {
  preco_cents: "preco",
  condominio_cents: "condominio",
  area_m2: "area",
};

function Campo({
  id,
  rotulo,
  dica,
  erro,
  className,
  children,
}: {
  id: string;
  rotulo: string;
  dica?: string;
  erro?: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div className={className}>
      <Label htmlFor={id} className="mb-1.5 block text-sm font-medium">
        {rotulo}
      </Label>
      {children}
      {erro ? (
        <p id={`${id}-erro`} className="mt-1 text-xs text-error-fg" role="alert">
          {erro}
        </p>
      ) : dica ? (
        <p className="mt-1 text-xs text-text-muted">{dica}</p>
      ) : null}
    </div>
  );
}

/**
 * Cadastro e edição do imóvel. Sem `id`, cadastra e leva para a página do
 * imóvel, onde entram as fotos (o caminho da foto no bucket precisa do id).
 * Com `id`, salva e fica.
 */
export function FormularioDoImovel({ id, inicial }: { id?: string; inicial?: RascunhoDoImovel }) {
  const t = useT();
  const router = useRouter();
  const [r, setR] = React.useState<RascunhoDoImovel>(inicial ?? RASCUNHO_VAZIO);
  const [erros, setErros] = React.useState<Record<string, string>>({});
  const [salvando, setSalvando] = React.useState(false);

  const mudar =
    (campo: keyof RascunhoDoImovel) =>
    (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => {
      setR((atual) => ({ ...atual, [campo]: e.target.value }));
      if (erros[campo]) setErros(({ [campo]: _, ...resto }) => resto);
    };

  /** Erros com o nome da API (`preco_cents`) ou do rascunho (`preco`) → campo da tela. */
  function errosNaTela(daApi: Record<string, unknown>): Record<string, string> {
    const saida: Record<string, string> = {};
    for (const [campo, msg] of Object.entries(daApi)) {
      if (typeof msg !== "string") continue;
      // A mensagem é de um conjunto fechado (`MENSAGENS_DO_CADASTRO`), e cada
      // uma tem tradução. Fora dele (erro que ninguém previu), sai como veio.
      saida[CAMPO_DA_API[campo] ?? campo] = ehMensagemDoCadastro(msg)
        ? t(MENSAGENS_DO_CADASTRO[msg])
        : msg;
    }
    return saida;
  }

  async function salvar(e: React.FormEvent) {
    e.preventDefault();
    const lido = corpoDoRascunho(r);
    if (!lido.ok) {
      setErros(errosNaTela(lido.erros));
      // Leva o foco ao primeiro campo com problema: no celular ele pode estar fora da tela.
      const primeiro = Object.keys(errosNaTela(lido.erros))[0];
      if (primeiro) document.getElementById(`imovel-${primeiro}`)?.focus();
      return;
    }
    setSalvando(true);
    try {
      if (id) {
        await apiClient.put(`/api/v1/imoveis/${id}`, lido.corpo);
        toast.success(t("Imóvel salvo"));
        router.refresh();
      } else {
        // O apiClient devolve o envelope inteiro: `{ data: { id } }`.
        const criado = await apiClient.post<{ data: { id: string } }>(
          "/api/v1/imoveis",
          lido.corpo,
        );
        toast.success(t("Imóvel cadastrado. Agora adicione as fotos."));
        router.push(`/app/imoveis/${criado.data.id}`);
      }
    } catch (erro) {
      if (erro instanceof ApiError && (erro.status === 422 || erro.status === 409)) {
        setErros(errosNaTela(erro.details ?? {}));
      }
      showApiError(erro);
    } finally {
      setSalvando(false);
    }
  }

  const props = (campo: keyof RascunhoDoImovel) => ({
    id: `imovel-${campo}`,
    value: r[campo],
    onChange: mudar(campo),
    "aria-invalid": erros[campo] ? true : undefined,
    "aria-describedby": erros[campo] ? `imovel-${campo}-erro` : undefined,
  });

  return (
    <form
      onSubmit={salvar}
      noValidate
      className="flex flex-col gap-8"
      data-testid="formulario-imovel"
    >
      <fieldset className="grid gap-4 sm:grid-cols-2">
        <legend className="mb-3 text-base font-semibold">{t("O imóvel")}</legend>
        <Campo id="imovel-nome" rotulo={t("Título")} erro={erros.nome} className="sm:col-span-2">
          <Input
            {...props("nome")}
            placeholder={t("Ex.: Casa com pátio no Centro")}
            maxLength={200}
          />
        </Campo>
        <Campo id="imovel-finalidade" rotulo={t("Finalidade")} erro={erros.finalidade}>
          <select {...props("finalidade")} className={CLASSE_DO_SELECT}>
            <option value="">{t("Escolha")}</option>
            {FINALIDADES.map((f) => (
              <option key={f} value={f}>
                {t(ROTULO_DA_FINALIDADE[f])}
              </option>
            ))}
          </select>
        </Campo>
        <Campo id="imovel-tipo" rotulo={t("Tipo")} erro={erros.tipo}>
          <select {...props("tipo")} className={CLASSE_DO_SELECT}>
            <option value="">{t("Escolha")}</option>
            {TIPOS_DE_IMOVEL.map((tipo) => (
              <option key={tipo} value={tipo}>
                {t(ROTULO_DO_TIPO[tipo])}
              </option>
            ))}
          </select>
        </Campo>
        <Campo id="imovel-cidade" rotulo={t("Cidade")} erro={erros.cidade}>
          <Input {...props("cidade")} autoComplete="address-level2" maxLength={120} />
        </Campo>
        <Campo id="imovel-bairro" rotulo={t("Bairro (opcional)")} erro={erros.bairro}>
          <Input {...props("bairro")} maxLength={120} />
        </Campo>
      </fieldset>

      <fieldset className="grid gap-4 sm:grid-cols-2">
        <legend className="mb-3 text-base font-semibold">{t("Valores")}</legend>
        <Campo
          id="imovel-preco"
          rotulo={t("Preço (R$)")}
          erro={erros.preco}
          dica={t("Venda, ou o aluguel por mês. Ex.: 450.000,00")}
        >
          <Input {...props("preco")} inputMode="decimal" className="tabular-nums" />
        </Campo>
        <Campo
          id="imovel-condominio"
          rotulo={t("Condomínio (R$, opcional)")}
          erro={erros.condominio}
          dica={t("Por mês. Ex.: 380,00")}
        >
          <Input {...props("condominio")} inputMode="decimal" className="tabular-nums" />
        </Campo>
      </fieldset>

      <fieldset className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        <legend className="mb-3 text-base font-semibold">{t("Medidas (opcionais)")}</legend>
        <Campo id="imovel-quartos" rotulo={t("Quartos")} erro={erros.quartos}>
          <Input {...props("quartos")} inputMode="numeric" className="tabular-nums" />
        </Campo>
        <Campo id="imovel-suites" rotulo={t("Suítes")} erro={erros.suites}>
          <Input {...props("suites")} inputMode="numeric" className="tabular-nums" />
        </Campo>
        <Campo id="imovel-vagas" rotulo={t("Vagas")} erro={erros.vagas}>
          <Input {...props("vagas")} inputMode="numeric" className="tabular-nums" />
        </Campo>
        <Campo id="imovel-area" rotulo={t("Área (m²)")} erro={erros.area}>
          <Input {...props("area")} inputMode="decimal" className="tabular-nums" />
        </Campo>
      </fieldset>

      <fieldset className="grid gap-4 sm:grid-cols-2">
        <legend className="mb-3 text-base font-semibold">{t("Divulgação")}</legend>
        <Campo
          id="imovel-descricao"
          rotulo={t("Descrição (opcional)")}
          erro={erros.descricao}
          className="sm:col-span-2"
        >
          <Textarea {...props("descricao")} rows={5} maxLength={5000} />
        </Campo>
        <Campo id="imovel-link" rotulo={t("Link do anúncio (opcional)")} erro={erros.link}>
          <Input {...props("link")} type="url" inputMode="url" placeholder="https://" />
        </Campo>
        <Campo
          id="imovel-codigo"
          rotulo={t("Código (opcional)")}
          erro={erros.codigo}
          dica={t("Em branco, o sistema cria um.")}
        >
          <Input {...props("codigo")} maxLength={60} />
        </Campo>
        <Campo id="imovel-status" rotulo={t("Situação")} erro={erros.status}>
          <select {...props("status")} className={CLASSE_DO_SELECT}>
            {STATUS_DO_IMOVEL.map((s) => (
              <option key={s} value={s}>
                {t(ROTULO_DO_STATUS[s])}
              </option>
            ))}
          </select>
        </Campo>
      </fieldset>

      <div className="flex flex-col-reverse gap-3 border-t pt-6 sm:flex-row sm:justify-end">
        <Button type="button" variant="ghost" onClick={() => router.push("/app/imoveis")}>
          {t(id ? "Voltar para a lista" : "Cancelar")}
        </Button>
        <Button type="submit" disabled={salvando} data-testid="salvar-imovel">
          {t(salvando ? "Salvando…" : id ? "Salvar alterações" : "Cadastrar e adicionar fotos")}
        </Button>
      </div>
    </form>
  );
}
