// The site shows each example starting from a Library input, the trigger a real install uses (a
// library's files go to the workflow that feeds it). The recording queues each clip by hand, so
// its workflows start from a Manual input; the walk past the trigger is the same either way, and
// the trigger's own trace entry differs only in its name ("start: Library input"). These turn a
// recorded example into the one the site shows: the trigger swapped for a Library input naming the
// example's library, and its trace entries renamed with it.

const MANUAL_INPUT = 'core:input-manual';
const LIBRARY_INPUT = 'core:input-library';
const MANUAL_START = 'start: Manual input';
const LIBRARY_START = 'start: Library input';

/** A library the site names: the id a Library input stores, and the name its card shows. */
export interface ShownLibrary {
  id: string;
  name: string;
}

interface Node {
  id: string;
  type: string;
  settings?: unknown;
}

interface Entry {
  nodeId: string;
  reason: string;
}

interface RecordedExample {
  graph: { nodes: Node[] };
  jobs: { trace: Entry[] }[];
}

/** The example with its Manual input as a Library input of `library`; anything else unchanged. */
export function asLibraryInput<T extends RecordedExample>(example: T, library: ShownLibrary): T {
  const triggers = new Set(
    example.graph.nodes.filter((n) => n.type === MANUAL_INPUT).map((n) => n.id),
  );
  if (triggers.size === 0) return example;
  return {
    ...example,
    graph: {
      ...example.graph,
      nodes: example.graph.nodes.map((n) =>
        triggers.has(n.id) ? { ...n, type: LIBRARY_INPUT, settings: { libraryId: library.id } } : n,
      ),
    },
    jobs: example.jobs.map((job) => ({
      ...job,
      trace: job.trace.map((e) =>
        triggers.has(e.nodeId) && e.reason === MANUAL_START ? { ...e, reason: LIBRARY_START } : e,
      ),
    })),
  };
}
