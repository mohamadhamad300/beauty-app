declare module 'lucide-react-native' {
  import type { ComponentType } from 'react';

  interface LucideProps {
    color?: string;
    size?: number | string;
    fill?: string;
    strokeWidth?: number | string;
    absoluteStrokeWidth?: boolean;
    style?: any;
  }

  type LucideIcon = ComponentType<LucideProps>;

  export const Activity: LucideIcon;
  export const AlertCircle: LucideIcon;
  export const AlertTriangle: LucideIcon;
  export const ArrowLeft: LucideIcon;
  export const Bell: LucideIcon;
  export const Camera: LucideIcon;
  export const CheckCircle: LucideIcon;
  export const CheckCircle2: LucideIcon;
  export const ChevronRight: LucideIcon;
  export const Circle: LucideIcon;
  export const Clock: LucideIcon;
  export const Download: LucideIcon;
  export const Droplets: LucideIcon;
  export const Eye: LucideIcon;
  export const EyeOff: LucideIcon;
  export const FileText: LucideIcon;
  export const Flashlight: LucideIcon;
  export const FlaskConical: LucideIcon;
  export const Home: LucideIcon;
  export const Leaf: LucideIcon;
  export const LogIn: LucideIcon;
  export const LogOut: LucideIcon;
  export const Menu: LucideIcon;
  export const Minus: LucideIcon;
  export const Palette: LucideIcon;
  export const RefreshCw: LucideIcon;
  export const Ruler: LucideIcon;
  export const Rocket: LucideIcon;
  export const Save: LucideIcon;
  export const Scan: LucideIcon;
  export const ScanLine: LucideIcon;
  export const Send: LucideIcon;
  export const ShieldCheck: LucideIcon;
  export const ShoppingCart: LucideIcon;
  export const Sparkles: LucideIcon;
  export const Star: LucideIcon;
  export const Stethoscope: LucideIcon;
  export const Sun: LucideIcon;
  export const SunMedium: LucideIcon;
  export const TrendingDown: LucideIcon;
  export const TrendingUp: LucideIcon;
  export const Upload: LucideIcon;
  export const UserPlus: LucideIcon;
  export const Video: LucideIcon;
  export const Wifi: LucideIcon;
  export const WifiOff: LucideIcon;
  export const X: LucideIcon;
}
