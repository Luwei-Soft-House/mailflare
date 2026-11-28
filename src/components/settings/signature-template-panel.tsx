"use client";

import { useState } from "react";
import { useLanguage } from "@/components/language-provider";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
	SIGNATURE_TEMPLATES,
	defaultSignatureTemplate,
	renderSignature,
	type SignatureTemplateId,
} from "@/lib/branding/signature-templates";

type Props = {
	address: string;
	hostname: string;
	displayName: string | null;
	disabled?: boolean;
	onApply: (html: string) => void;
};

/** Gera a assinatura padrão da empresa a partir de nome, cargo e telefone; o resultado continua editável. */
export function SignatureTemplatePanel({ address, hostname, displayName, disabled, onApply }: Props) {
	const { t } = useLanguage();
	const [model, setModel] = useState<SignatureTemplateId>(defaultSignatureTemplate(hostname).id);
	const [nome, setNome] = useState(displayName ?? "");
	const [cargo, setCargo] = useState("");
	const [telefone, setTelefone] = useState("");
	const [syncedName, setSyncedName] = useState(displayName);

	// O nome do perfil pode mudar na mesma tela: acompanha enquanto a pessoa não editou o campo.
	if (syncedName !== displayName) {
		if (nome === (syncedName ?? "")) setNome(displayName ?? "");
		setSyncedName(displayName);
	}

	const apply = () => {
		if (!disabled && nome.trim()) onApply(renderSignature(model, { nome, cargo, telefone, email: address }));
	};
	// Os campos ficam dentro do formulário de assinatura: Enter aplica o modelo em vez de salvar o HTML anterior.
	const applyOnEnter = (event: React.KeyboardEvent<HTMLInputElement>) => {
		if (event.key !== "Enter") return;
		event.preventDefault();
		apply();
	};

	return (
		<details className="rounded-xl border border-neutral-200 bg-neutral-50 p-4">
			<summary className="cursor-pointer text-sm font-medium text-neutral-800">{t("settings.signature.template.title")}</summary>
			<p className="mt-2 text-xs leading-5 text-neutral-500">{t("settings.signature.template.hint")}</p>
			<div className="mt-3 grid gap-3 sm:grid-cols-2">
				<div className="space-y-1 sm:col-span-2">
					<Label htmlFor="signatureTemplateModel">{t("settings.signature.template.model")}</Label>
					<select
						id="signatureTemplateModel"
						className="flex h-9 w-full rounded-md border border-neutral-200 bg-white px-3 text-sm"
						value={model}
						onChange={(event) => setModel(event.target.value as SignatureTemplateId)}
						disabled={disabled}
					>
						{SIGNATURE_TEMPLATES.map((template) => (
							<option key={template.id} value={template.id}>{template.label}</option>
						))}
					</select>
				</div>
				<div className="space-y-1">
					<Label htmlFor="signatureTemplateName">{t("settings.signature.template.name")}</Label>
					<Input id="signatureTemplateName" value={nome} onChange={(event) => setNome(event.target.value)} onKeyDown={applyOnEnter} disabled={disabled} />
				</div>
				<div className="space-y-1">
					<Label htmlFor="signatureTemplateRole">{t("settings.signature.template.role")}</Label>
					<Input id="signatureTemplateRole" value={cargo} onChange={(event) => setCargo(event.target.value)} onKeyDown={applyOnEnter} disabled={disabled} />
				</div>
				<div className="space-y-1 sm:col-span-2">
					<Label htmlFor="signatureTemplatePhone">{t("settings.signature.template.phone")}</Label>
					<Input id="signatureTemplatePhone" value={telefone} onChange={(event) => setTelefone(event.target.value)} inputMode="tel" onKeyDown={applyOnEnter} disabled={disabled} />
				</div>
			</div>
			<Button
				type="button"
				variant="outline"
				className="mt-3"
				disabled={disabled || !nome.trim()}
				onClick={apply}
			>
				{t("settings.signature.template.apply")}
			</Button>
		</details>
	);
}
