import React, { useState } from 'react';
import { ChevronRight, ChevronDown } from 'lucide-react';
import type { BOMTreeNode as BOMTreeNodeType } from '@/api/bom';

interface Props {
    node: BOMTreeNodeType;
    depth?: number;
    selectedProducts: ReadonlySet<string>;
    onToggle: (node: BOMTreeNodeType, selected: boolean) => void;
}

const BOMTreeNode: React.FC<Props> = ({ node, depth = 0, selectedProducts, onToggle }) => {
    const [isExpanded, setIsExpanded] = useState(depth < 2);
    const hasChildren = node.children && node.children.length > 0;

    return (
        <div className="select-none">
            <label
                className={`flex min-h-11 min-w-0 cursor-pointer items-center gap-2 rounded-lg px-3 py-2 transition-colors hover:bg-secondary ${depth === 0 ? 'bg-primary/5 font-semibold' : ''}`}
                style={{ paddingLeft: `clamp(0.75rem, ${depth * 1.5 + 0.75}rem, 4rem)` }}
            >
                <button
                    type="button"
                    onClick={(event) => {
                        event.preventDefault();
                        if (hasChildren) setIsExpanded(!isExpanded);
                    }}
                    aria-label={isExpanded ? `Collapse ${node.product_name}` : `Expand ${node.product_name}`}
                    aria-expanded={isExpanded}
                    className={`flex size-10 flex-shrink-0 items-center justify-center rounded-md outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 ${!hasChildren ? 'invisible' : ''}`}
                >
                    {isExpanded ? (
                        <ChevronDown className="w-4 h-4 text-muted-foreground" />
                    ) : (
                        <ChevronRight className="w-4 h-4 text-muted-foreground" />
                    )}
                </button>

                <span className="min-w-0 flex-1 break-words text-sm">
                    {node.product_name}
                    {node.cabinet_position && (
                        <span className="ml-2 inline-block text-xs text-muted-foreground">
                            (Position: {node.cabinet_position})
                        </span>
                    )}
                </span>

                <input
                    type="checkbox"
                    checked={selectedProducts.has(node.product_name)}
                    onChange={(event) => onToggle(node, event.target.checked)}
                    className="size-5 shrink-0 cursor-pointer accent-primary"
                    aria-label={`Select ${node.product_name}`}
                />
            </label>

            {hasChildren && isExpanded && (
                <div className="mt-1">
                    {node.children.map((child, index) => (
                        <BOMTreeNode
                            key={`${child.product_name}-${index}`}
                            node={child}
                            depth={depth + 1}
                            selectedProducts={selectedProducts}
                            onToggle={onToggle}
                        />
                    ))}
                </div>
            )}
        </div>
    );
};

export default BOMTreeNode;
