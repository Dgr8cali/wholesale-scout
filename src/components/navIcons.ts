import {
  ArrowLeftRightIcon, AwardIcon, ShieldCheckIcon, BanknoteIcon, CalendarCheckIcon, ChartPieIcon, CircleHelpIcon, CirclePlusIcon, ClipboardListIcon,
  FactoryIcon, FileSpreadsheetIcon, FlaskConicalIcon, HouseIcon, KanbanIcon, KeyRoundIcon, LayoutDashboardIcon,
  LightbulbIcon, ListChecksIcon, ListFilterIcon, PackagePlusIcon, PackageSearchIcon, RepeatIcon, RocketIcon,
  Clock3Icon, SettingsIcon, StarIcon, StoreIcon, TelescopeIcon, TextSearchIcon, TruckIcon, WarehouseIcon, type LucideIcon,
} from "lucide-react";

/** Each page's own icon. "?" is Help's alone. */
export const NAV_ICON: Record<string, LucideIcon> = {
  "/": HouseIcon, "/settings": SettingsIcon, "/help": CircleHelpIcon,
  "/runs": ListChecksIcon, "/products": PackageSearchIcon, "/suppliers": TruckIcon, "/find-suppliers": TelescopeIcon, "/shortlist": StarIcon,
  "/new-run": CirclePlusIcon, "/sellers": StoreIcon, "/brands": AwardIcon,
  "/plan": ClipboardListIcon,
  "/pl": KanbanIcon, "/pl/candidates": FlaskConicalIcon, "/pl/niches": ChartPieIcon, "/pl/suppliers": FactoryIcon,
  "/ads/dashboard": LayoutDashboardIcon, "/ads/proposals": LightbulbIcon, "/ads/launch": RocketIcon, "/ads/search-terms": TextSearchIcon, "/ads/keywords": KeyRoundIcon, "/ads/listings": ShieldCheckIcon, "/ads/profit": BanknoteIcon,
  "/ads/rules": ListFilterIcon, "/ads/dayparting": Clock3Icon, "/ads/review": CalendarCheckIcon,
  "/stock/levels": WarehouseIcon, "/stock/purchases": PackagePlusIcon, "/stock/reorder": RepeatIcon, "/stock/movements": ArrowLeftRightIcon,
  "/stock/sales": BanknoteIcon, "/stock/import": FileSpreadsheetIcon,
};
