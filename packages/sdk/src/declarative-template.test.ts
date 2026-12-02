import { describe, expect, it } from 'vitest';
import {
  allSet,
  encodeUrlValue,
  parseTemplate,
  renderJson,
  renderText,
  renderUrl,
  TemplateError,
  type TemplateValues,
} from './declarative-template.ts';

const values = (over: Partial<TemplateValues> = {}): TemplateValues => ({
  settings: { url: 'http://larchlight:7070/', apiKey: 'K-123', empty: '' },
  node: { priority: 'high', count: 3 },
  file: { path: '/media/Show/a b.mkv', name: 'a b.mkv', afterBytes: 10 },
  job: { problems: ['one', 'two'], outcome: 'replaced' },
  ...over,
});

describe('parseTemplate', () => {
  it('splits literal text and placeholders', () => {
    expect(parseTemplate('a {settings.url} b {response.data.items.0.id}')).toEqual([
      'a ',
      { scope: 'settings', key: 'url' },
      ' b ',
      { scope: 'response', key: 'data.items.0.id' },
    ]);
  });

  it.each([
    ['{settings.a + 1}'],
    ['{settings.a | upper}'],
    ['{settings.a ?? "x"}'],
    ['{{settings.a}}'],
    ['{settings.a.b}'],
    ['{env.HOME}'],
    ['{process.env}'],
    ['{settings[a]}'],
    ['{ settings.a }'],
    ['{settings.a}}'],
    ['{settings.constructor.name}'],
    ['{}'],
    ['a } b'],
    ['open {settings.a'],
  ])('is never an expression: %s is refused', (template) => {
    expect(() => parseTemplate(template)).toThrow(TemplateError);
  });

  it('refuses file and job values it does not know', () => {
    expect(() => parseTemplate('{file.contents}')).toThrow(/not a file value/);
    expect(() => parseTemplate('{job.secret}')).toThrow(/not a job value/);
  });
});

describe('rendering', () => {
  it('puts a value in once: a value that looks like a placeholder stays text', () => {
    const v = values({ file: { name: '{settings.apiKey}.mkv' } });
    expect(renderText('file {file.name}', v)).toBe('file {settings.apiKey}.mkv');
    expect(renderJson({ text: '{file.name}' }, v)).toEqual({ text: '{settings.apiKey}.mkv' });
    expect(renderUrl('{settings.url}/f/{file.name}', v)).toBe(
      'http://larchlight:7070/f/%7Bsettings.apiKey%7D.mkv',
    );
  });

  it('url: the base as it is, every later value percent-encoded as one segment', () => {
    const v = values({ file: { name: 'a/../b?c=d#e&f.mkv', dots: '..' } });
    expect(renderUrl('{settings.url}/files/{file.name}', v)).toBe(
      'http://larchlight:7070/files/a%2F..%2Fb%3Fc%3Dd%23e%26f.mkv',
    );
    for (const dots of ['..', '.']) {
      const v2 = values({ file: { name: dots } });
      expect(() => renderUrl('{settings.url}/api/{file.name}/x', v2)).toThrow(/segment/);
    }
    expect(() =>
      renderUrl('{settings.url}/api/.{file.name}', values({ file: { name: '.' } })),
    ).toThrow(/segment/);
    // Dots in the query are data, and a dotted name inside a segment is fine.
    expect(renderUrl('{settings.url}/a?x={file.name}', values({ file: { name: '..' } }))).toBe(
      'http://larchlight:7070/a?x=..',
    );
    expect(encodeUrlValue('a..b')).toBe('a..b');
  });

  it('url: refuses a template that does not start with a setting', () => {
    expect(() => renderUrl('http://elsewhere/{settings.url}', values())).toThrow(TemplateError);
    expect(() => renderUrl('{file.path}/x', values())).toThrow(TemplateError);
  });

  it('json: one placeholder keeps its type; text is quoted by the serializer', () => {
    const v = values({ file: { name: 'say "hi"\n}, "admin": true, {', afterBytes: 10 } });
    const body = renderJson(
      { size: '{file.afterBytes}', list: '{job.problems}', n: '{node.missing}', t: '{file.name}' },
      v,
    );
    expect(body).toEqual({
      size: 10,
      list: ['one', 'two'],
      n: null,
      t: 'say "hi"\n}, "admin": true, {',
    });
    expect(JSON.parse(JSON.stringify(body))).toEqual(body);
    expect(Object.keys(body as object)).toEqual(['size', 'list', 'n', 't']);
  });

  it('json: keys are never templates', () => {
    expect(renderJson({ '{settings.apiKey}': 'x' }, values())).toEqual({
      '{settings.apiKey}': 'x',
    });
  });

  it('text: numbers, lists and missing values', () => {
    expect(renderText('{node.count} {job.problems} [{node.missing}]', values())).toBe(
      '3 ["one","two"] []',
    );
  });

  it('allSet: every value present and not empty', () => {
    expect(allSet('{settings.apiKey}', values())).toBe(true);
    expect(allSet('{settings.empty}', values())).toBe(false);
    expect(allSet('{settings.none}', values())).toBe(false);
  });

  it('a value from a prototype is never read', () => {
    expect(renderText('[{settings.toString}]', values())).toBe('[]');
    expect(renderText('[{response.constructor}]', values({ response: {} }))).toBe('[]');
  });
});
