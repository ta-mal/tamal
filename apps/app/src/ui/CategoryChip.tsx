import './category.css';

/** The name of a category on its own colour, the same as its part of the `CategoryBar`. */
export function CategoryChip({ name, color }: { name: string; color: string }) {
  return (
    <span className="category-chip" style={{ background: color }}>
      {name}
    </span>
  );
}
