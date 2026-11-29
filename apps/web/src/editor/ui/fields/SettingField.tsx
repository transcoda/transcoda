import { nullOnClear } from '../../model/schema-fields.ts';
import { BooleanField } from './BooleanField.tsx';
import { CodecListField } from './CodecListField.tsx';
import { EnumField } from './EnumField.tsx';
import { EnumListField } from './EnumListField.tsx';
import type { FieldProps } from './Field.tsx';
import { GroupField } from './GroupField.tsx';
import { LanguageField } from './LanguageField.tsx';
import { LanguageListField } from './LanguageListField.tsx';
import { NumberField } from './NumberField.tsx';
import { NumberListField } from './NumberListField.tsx';
import { ObjectListField } from './ObjectListField.tsx';
import { RawJsonField } from './RawJsonField.tsx';
import { StringListField } from './StringListField.tsx';
import { TextField } from './TextField.tsx';
import { VariantField } from './VariantField.tsx';

/**
 * The control for a field's spec kind (the form generator's single entry point; nested shapes
 * render their inner fields through it too). A required nullable setting that is emptied stores
 * `null`, since its key cannot be removed (`nullOnClear`).
 */
export function SettingField(props: FieldProps) {
  const p: FieldProps = nullOnClear(props.def)
    ? { ...props, onChange: (v) => props.onChange(v === undefined ? null : v) }
    : props;
  switch (p.def.spec.kind) {
    case 'boolean':
      return <BooleanField {...p} />;
    case 'number':
      return <NumberField {...p} />;
    case 'enum':
    case 'number-enum':
      return <EnumField {...p} />;
    case 'url':
    case 'password':
    case 'text':
      return <TextField {...p} />;
    case 'language':
      return <LanguageField {...p} />;
    case 'languages':
      return <LanguageListField {...p} />;
    case 'enum-list':
      return <EnumListField {...p} />;
    case 'string-list':
      return <StringListField {...p} />;
    case 'number-list':
      return <NumberListField {...p} />;
    case 'codec-list':
      return <CodecListField {...p} />;
    case 'group':
      return <GroupField {...p} Control={SettingField} />;
    case 'object-list':
      return <ObjectListField {...p} Control={SettingField} />;
    case 'variant':
      return <VariantField {...p} Control={SettingField} />;
    case 'path-mappings':
    // Only plugin settings carry this marker; the node inspector never sees it.
    case 'raw':
      return <RawJsonField {...p} />;
  }
}
