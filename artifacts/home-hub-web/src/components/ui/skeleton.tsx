import { cn } from '@/lib/utils';

function Skeleton({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn('hh-bone rounded-md', className)}
      {...props}
    />
  );
}

export { Skeleton };
