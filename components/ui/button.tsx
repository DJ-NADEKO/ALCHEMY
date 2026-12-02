import { cva } from "class-variance-authority";
import type { ComponentProps } from "react";
const style = cva(
  "inline-flex items-center justify-center rounded-md px-4 py-2 font-medium focus-visible:outline-2 disabled:opacity-50",
  {
    variants: {
      variant: {
        default: "bg-[#e5c787] text-[#111b29]",
        outline: "border border-[#40516a] text-[#e5c787]",
      },
    },
    defaultVariants: { variant: "default" },
  },
);
export function Button({
  variant,
  className,
  ...props
}: ComponentProps<"button"> & { variant?: "default" | "outline" }) {
  return <button className={style({ variant, className })} {...props} />;
}
