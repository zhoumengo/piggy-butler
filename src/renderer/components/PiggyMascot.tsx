import piggyAdvisor from "../assets/piggy-advisor.png";
import piggyFridge from "../assets/piggy-fridge.svg";
import piggyHome from "../assets/piggy-home.svg";
import piggyIcon from "../assets/piggy-icon.png";
import piggyLedger from "../assets/piggy-ledger.png";

const artwork = { icon: piggyIcon, ledger: piggyLedger, advisor: piggyAdvisor, fridge: piggyFridge, home: piggyHome };
type Variant = keyof typeof artwork;

export function PiggyMascot({ variant, size = 40 }: { variant: Variant; size?: number }) {
  return <img className="piggy-mascot" data-variant={variant} src={artwork[variant]} alt="" width={size} height={size} />;
}

export function EmptyMascot({ variant, title, children }: {
  variant: Exclude<Variant, "icon">; title: string; children?: string;
}) {
  return <div className="empty-mascot">
    <PiggyMascot variant={variant} size={76} />
    <div><p className="empty-title">{title}</p>{children && <p className="empty-hint">{children}</p>}</div>
  </div>;
}

export function AdvisorBadge() {
  return <span className="advisor-badge"><PiggyMascot variant="advisor" size={28} />猪猪顾问</span>;
}
