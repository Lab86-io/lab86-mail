'use client';

import { ChevronDown } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

export type FilesLayout = 'list' | 'grid';

const TYPES = [
  ['all', 'All types'],
  ['documents', 'Documents'],
  ['pdf', 'PDFs'],
  ['images', 'Images'],
  ['folders', 'Folders'],
] as const;
const ORDERS = [
  ['name', 'By name'],
  ['modified', 'Recently changed'],
] as const;
const LAYOUTS = [
  ['list', 'List'],
  ['grid', 'Grid'],
] as const;

/** A filter that hides files names itself on the button. The other choices stay in the menu. */
export function filesViewLabel(type: string): string {
  return type === 'all' ? 'View' : (TYPES.find(([id]) => id === type)?.[1] ?? 'View');
}

function Choices({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: readonly (readonly [string, string])[];
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <DropdownMenuRadioGroup aria-label={label} value={value} onValueChange={onChange}>
      <DropdownMenuLabel>{label}</DropdownMenuLabel>
      {options.map(([id, text]) => (
        <DropdownMenuRadioItem key={id} value={id}>
          {text}
        </DropdownMenuRadioItem>
      ))}
    </DropdownMenuRadioGroup>
  );
}

/** The type, the order, and the layout of the file list, in one control on every width. */
export function FilesViewMenu({
  type,
  onType,
  order,
  onOrder,
  layout,
  onLayout,
}: {
  type: string;
  onType: (type: string) => void;
  order: string;
  onOrder: (order: string) => void;
  layout: FilesLayout;
  onLayout: (layout: FilesLayout) => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="outline" size="sm" className="ml-auto" data-files-view>
          {filesViewLabel(type)}
          <ChevronDown className="size-3" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <Choices label="Type" options={TYPES} value={type} onChange={onType} />
        <DropdownMenuSeparator />
        <Choices label="Order" options={ORDERS} value={order} onChange={onOrder} />
        <DropdownMenuSeparator />
        <Choices
          label="Layout"
          options={LAYOUTS}
          value={layout}
          onChange={(next) => onLayout(next as FilesLayout)}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
