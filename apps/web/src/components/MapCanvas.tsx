import "@xyflow/react/dist/style.css";
import { HEALTH_LABELS } from "@tishu/shared";
import {
  Background,
  type Node,
  type NodeProps,
  Position,
  ReactFlow,
  useNodesState,
  Handle,
} from "@xyflow/react";
import { useEffect, useMemo } from "react";
import {
  BOX,
  boxPeopleLine,
  type BranchSummary,
  layout,
  NEXT_TEXT,
  orderAfterDrag,
  siblingsOf,
  STATUS_LABELS,
  STATUS_PILL,
} from "@/lib/map";
import { HealthDot } from "@/components/HealthDot";
import { RiskPill, useBranchRisk } from "@/components/RiskRadar";
import type { PastProject } from "@/lib/map-history";
import type { OverlayMark } from "@/lib/map-overlays";
import { useTheme } from "@/lib/theme";
import { cn } from "@/lib/utils";

type BoxData = {
  project: PastProject;
  /** Step 3.07: a past day is on the map, so boxes show that day's counts instead of today's people. */
  past: boolean;
  /** Step 3.06: the overlay's word on this box, if any. */
  mark: OverlayMark | undefined;
  summary: BranchSummary | undefined;
  isRoot: boolean;
  selected: boolean;
  onSelect: () => void;
};
type BoxNode = Node<BoxData, "project">;

const handle = "!min-h-0 !min-w-0 !size-px !border-0 !bg-transparent";

function ProjectBox({ data }: NodeProps<BoxNode>) {
  const { project, summary, isRoot, selected, mark, past } = data;
  const branch = project.children.length;
  const risk = useBranchRisk();
  return (
    <>
      <Handle type="target" position={Position.Left} className={handle} />
      <button
        type="button"
        aria-pressed={selected}
        onClick={data.onSelect}
        className={cn(
          "relative flex size-full cursor-pointer flex-col justify-center gap-0.5 rounded-lg px-4 text-left text-base leading-5 text-foreground",
          selected ? "border-2 border-primary bg-accent/30" : "border border-border bg-card",
          !project.canContribute && "border-dashed",
          project.missing && "opacity-60",
        )}
      >
        {mark && (
          <span
            data-testid="map-mark"
            className={cn(
              "absolute -top-3 right-3 max-w-[85%] truncate rounded-full px-2 py-0.5 text-xs font-semibold shadow-sm",
              mark.tone,
            )}
          >
            <span className="sr-only">, </span>
            {mark.text}
          </span>
        )}
        <span className="flex flex-wrap items-center gap-1.5">
          <HealthDot level={project.health.level} labelled={false} />
          <b className={cn("font-bold", isRoot ? "text-lg" : "text-md")}>{project.name}</b>
          <span className="sr-only">{`, ${HEALTH_LABELS[project.health.level]}`}</span>
          {!isRoot && (
            <span
              className={cn(
                "rounded-xs px-[7px] py-0.5 text-xs font-semibold",
                branch > 0 ? "bg-muted text-secondary-foreground" : STATUS_PILL[project.status],
              )}
            >
              {branch > 0 ? `${branch} projects` : STATUS_LABELS[project.status]}
            </span>
          )}
          {!past && !project.missing && <RiskPill count={risk(project)} />}
        </span>
        <span className="truncate text-muted-foreground">
          {project.missing
            ? "Not on the map yet that day"
            : isRoot || past
              ? `${project.open} open · ${project.done} done`
              : boxPeopleLine(project.ownerName, summary?.people ?? [])}
        </span>
        {isRoot || past ? (
          <span
            className={cn(
              "font-semibold",
              project.overdue > 0 ? "text-danger" : "text-muted-foreground",
            )}
          >
            {project.overdue > 0 ? `${project.overdue} overdue` : "Nothing overdue"}
          </span>
        ) : (
          <span className={cn("truncate font-semibold", NEXT_TEXT[summary?.next.tone ?? "none"])}>
            {summary?.next.text ?? "Nothing open"}
          </span>
        )}
      </button>
      <Handle type="source" position={Position.Right} className={handle} />
    </>
  );
}

const NODE_TYPES = { project: ProjectBox };

/** The laptop map: a wired tree with React Flow and dagre. Loaded only on laptops, as it's a large download. */
export default function MapCanvas({
  roots,
  summaries,
  marks,
  past,
  selectedId,
  onSelect,
  canReorder,
  onReorder,
}: {
  roots: PastProject[];
  summaries: Map<string, BranchSummary>;
  marks: Map<string, OverlayMark>;
  past: boolean;
  selectedId: string | null;
  onSelect: (id: string) => void;
  canReorder: boolean;
  onReorder: (order: string[]) => void;
}) {
  const theme = useTheme();
  const { nodes: placed, edges } = useMemo(() => layout(roots), [roots]);
  const wanted = useMemo<BoxNode[]>(
    () =>
      placed.map(({ node, x, y }) => ({
        id: node.id,
        type: "project",
        position: { x, y },
        width: node.depth === 0 ? BOX.rootWidth : BOX.width,
        height: node.depth === 0 ? BOX.rootHeight : BOX.height,
        data: {
          project: node,
          summary: summaries.get(node.id),
          mark: marks.get(node.id),
          past,
          isRoot: node.depth === 0,
          selected: node.id === selectedId,
          onSelect: () => onSelect(node.id),
        },
      })),
    [placed, summaries, marks, past, selectedId, onSelect],
  );
  const [nodes, setNodes, onNodesChange] = useNodesState<BoxNode>(wanted);
  useEffect(() => setNodes(wanted), [wanted, setNodes]);

  return (
    <div className="h-full min-h-[480px] w-full" data-testid="project-map">
      <ReactFlow
        nodes={nodes}
        edges={edges.map((edge) => ({
          ...edge,
          type: "smoothstep",
          style: { stroke: "var(--control)", strokeWidth: 2 },
        }))}
        nodeTypes={NODE_TYPES}
        onNodesChange={onNodesChange}
        nodesDraggable={canReorder}
        nodesConnectable={false}
        elementsSelectable={false}
        // A box that can't be dragged or selected lets clicks through to the canvas, unless it has a click handler. Anyone but
        // an admin would then be unable to open a box. The button inside handles the keyboard.
        onNodeClick={(_event, node) => onSelect(node.id)}
        colorMode={theme === "dark" ? "dark" : theme === "light" ? "light" : "system"}
        fitView
        fitViewOptions={{ padding: 0.03, maxZoom: 1 }}
        minZoom={0.3}
        onNodeDragStop={(_event, dragged) => {
          const y = (id: string) => nodes.find((n) => n.id === id)?.position.y ?? 0;
          const order = orderAfterDrag(siblingsOf(roots, dragged.id), dragged.id, (id) =>
            id === dragged.id ? dragged.position.y : y(id),
          );
          if (order) onReorder(order);
          // Back into place: the saved order lays it out again.
          else setNodes(wanted);
        }}
      >
        <Background gap={24} color="var(--border)" />
      </ReactFlow>
    </div>
  );
}
