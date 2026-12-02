import { BaseEdge, EdgeLabelRenderer, type EdgeProps } from '@xyflow/react';
import { ARROW_SIZE, edgePath, TIP_INSET } from './edge-path.ts';
import { ARROWED, edgeStyle } from './edge-style.ts';
import type { TcEdge as TcEdgeType } from './types.ts';

export function TcEdge({ id, sourceX, sourceY, targetX, targetY, data }: EdgeProps<TcEdgeType>) {
  // Every tc-edge runs from an output on the right to an input on the left (TcHandle).
  const { path, labelX, labelY } = edgePath({ sourceX, sourceY, targetX, targetY });
  const style = edgeStyle(data);
  const arrow = ARROWED.has(style);
  // One marker per edge, coloured by the edge's class (markers do not inherit stroke colour).
  const markerId = `tc-arrow-${id.replace(/[^\w-]/g, '_')}`;
  return (
    <>
      {arrow && (
        <defs>
          {/* The path starts at the input, TIP_INSET short of it, so the head goes on its start,
              turned round, with the tip on the input's edge (`userSpaceOnUse`: 1 unit = 1 px). */}
          <marker
            id={markerId}
            className={`tc-arrow ${style}`}
            viewBox={`0 0 ${ARROW_SIZE} ${ARROW_SIZE}`}
            refX={ARROW_SIZE - TIP_INSET}
            refY={ARROW_SIZE / 2}
            markerUnits="userSpaceOnUse"
            markerWidth={ARROW_SIZE}
            markerHeight={ARROW_SIZE}
            orient="auto-start-reverse"
          >
            <path d={`M0 0 L${ARROW_SIZE} ${ARROW_SIZE / 2} L0 ${ARROW_SIZE} Z`} />
          </marker>
        </defs>
      )}
      <BaseEdge
        id={id}
        path={path}
        className={`tc-edge ${style}`}
        {...(arrow && { markerStart: `url(#${markerId})` })}
      />
      {style === 'edge-data' && data?.value && (
        <EdgeLabelRenderer>
          <div
            className="tc-edge-label nodrag nopan"
            style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)` }}
          >
            {data.value}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}
