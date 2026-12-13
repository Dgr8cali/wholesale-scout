import {
  ArrowLeftRightIcon, AwardIcon, BanknoteIcon, BotIcon, CalendarClockIcon, ChartPieIcon, CircleHelpIcon, CirclePlusIcon, ClipboardListIcon, FileSpreadsheetIcon,
  FlaskConicalIcon, HouseIcon, KanbanIcon, KeyRoundIcon, LightbulbIcon, ListChecksIcon, PackageIcon, PackagePlusIcon, PackageSearchIcon,
  ReceiptIcon, RepeatIcon, RocketIcon, SettingsIcon, StarIcon, StoreIcon, TelescopeIcon, TruckIcon, WarehouseIcon, type LucideIcon,
} from "lucide-react";

/** Each menu item's icon, and its tabs' (for ⌘K). "?" is Help's alone. */
export const NAV_ICON: Record<string, LucideIcon> = {
  "/": HouseIcon, "/settings": SettingsIcon, "/help": CircleHelpIcon,
  // Your products and Advertising.
  "/products": PackageIcon, "/ads/proposals": LightbulbIcon, "/ads/launch": RocketIcon, "/ads/keywords": KeyRoundIcon, "/ads/automation": BotIcon,
  // Money and Stock.
  "/ads/profit": BanknoteIcon, "/stock/levels": WarehouseIcon, "/stock/plan": CalendarClockIcon, "/stock/reorder": RepeatIcon, "/stock/purchases": PackagePlusIcon,
  "/stock/movements": ArrowLeftRightIcon, "/stock/sales": ReceiptIcon, "/stock/import": FileSpreadsheetIcon,
  // Find products: Wholesale, Private label, Suppliers.
  "/runs": ListChecksIcon, "/new-run": CirclePlusIcon, "/sourced-products": PackageSearchIcon, "/shortlist": StarIcon, "/sellers": StoreIcon, "/brands": AwardIcon, "/plan": ClipboardListIcon,
  "/pl": KanbanIcon, "/pl/candidates": FlaskConicalIcon, "/pl/niches": ChartPieIcon,
  "/suppliers": TruckIcon, "/find-suppliers": TelescopeIcon,
};
