import type { OfficeDocument } from './office.ts';

export type OfficeDocType = 'docx' | 'odt' | 'xlsx' | 'ods' | 'pptx' | 'odp' | 'rtf' | 'txt' | 'md';

export interface OfficeTemplate {
  id: string;
  label: string;
  ext: OfficeDocType;
  description: string;
  blank: boolean;
}

export const OFFICE_TYPE_LABELS: Record<OfficeDocType, string> = {
  docx: 'Word document',
  odt: 'OpenDocument text',
  xlsx: 'Excel spreadsheet',
  ods: 'OpenDocument spreadsheet',
  pptx: 'PowerPoint presentation',
  odp: 'OpenDocument presentation',
  rtf: 'Rich text',
  txt: 'Plain text',
  md: 'Markdown',
};

const DEFAULT_TYPES: OfficeDocType[] = ['docx', 'odt', 'xlsx', 'pptx', 'ods', 'odp', 'rtf', 'txt', 'md'];

export function extensionOf(name: string): string {
  const index = name.lastIndexOf('.');
  return index >= 0 ? name.slice(index + 1).toLowerCase() : '';
}

export function officeTypeForFile(file: OfficeDocument): OfficeDocType | null {
  const ext = extensionOf(file.label || file.id);
  return (DEFAULT_TYPES as string[]).includes(ext) ? ext as OfficeDocType : null;
}

export function supportedOfficeTypes(actions: Map<string, string>): OfficeDocType[] {
  const out: OfficeDocType[] = [];
  for (const ext of DEFAULT_TYPES) {
    if (actions.has(`${ext}:edit`) || actions.has(`${ext}:editnew`) || ext === 'md' || ext === 'txt') out.push(ext);
  }
  return out.length ? out : ['docx'];
}

export function templatesForTypes(types: readonly OfficeDocType[]): OfficeTemplate[] {
  return types.map(ext => ({
    id: `blank-${ext}`,
    label: `Blank ${OFFICE_TYPE_LABELS[ext]}`,
    ext,
    description: `Open or create a .${ext} file`,
    blank: true,
  }));
}

export function isDraftOfficeFile(file: OfficeDocument): boolean {
  const name = (file.label || file.id).toLowerCase();
  return name.startsWith('draft-') || name.startsWith('draft ');
}

export function documentsForType(documents: readonly OfficeDocument[], ext: OfficeDocType): OfficeDocument[] {
  return documents.filter(document => extensionOf(document.label || document.id) === ext);
}
