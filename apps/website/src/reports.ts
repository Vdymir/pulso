import enPortfolio from "./assets/en-portfolio.png";
import enOverview from "./assets/en-overview.webp";
import enErrors from "./assets/en-errors.webp";
import enRevenue from "./assets/en-revenue.webp";
import enDetail from "./assets/en-detail.webp";
import enFunnels from "./assets/en-funnels.webp";
import enExperiments from "./assets/en-experiments.webp";
import enPerformance from "./assets/en-performance.webp";
import esPortfolio from "./assets/es-portfolio.png";
import esOverview from "./assets/es-overview.webp";
import esErrors from "./assets/es-errors.webp";
import esRevenue from "./assets/es-revenue.webp";
import esDetail from "./assets/es-detail.webp";
import esFunnels from "./assets/es-funnels.webp";
import esExperiments from "./assets/es-experiments.webp";
import esPerformance from "./assets/es-performance.webp";

// These reports and the compact charts use the same 30-day demo snapshot.
export const reports = (es: boolean) => ({
  portfolio: es ? esPortfolio : enPortfolio,
  overview: es ? esOverview : enOverview,
  errors: es ? esErrors : enErrors,
  revenue: es ? esRevenue : enRevenue,
  detail: es ? esDetail : enDetail,
  funnels: es ? esFunnels : enFunnels,
  experiments: es ? esExperiments : enExperiments,
  performance: es ? esPerformance : enPerformance,
});

export const trends = {
  portfolio: [
    165.9, 131.93, 61.97, 65.92, 185.92, 57.93, 79.95, 133.94, 137.93, 303.91, 239.89, 305.85, 143.91, 353.85, 203.9, 277.9,
    243.9, 147.9, 413.83, 301.8, 245.89, 199.89, 403.85, 265.92, 193.84, 135.87, 167.89, 401.84, 199.88, 233.85,
  ],
  overview: [
    110, 119, 98, 112, 119, 148, 174, 191, 173, 172, 159, 177, 181, 169, 156, 154, 161, 153, 150, 166, 160, 150, 142, 148, 150,
    139, 148, 159, 127, 112,
  ],
  errors: [22, 10, 14, 18, 19, 25, 33, 26, 29, 32, 23, 16, 21, 12, 18, 13, 12, 15, 16, 15, 13, 12, 14, 12, 12, 14, 11, 13, 16, 7],
  revenue: [
    131.94, 23.97, 57.98, 31.96, 81.95, 23.97, 65.97, 123.95, 123.95, 7.99, 123.95, 105.92, 131.94, 147.92, 89.94, 89.94, 139.93,
    131.94, 297.89, 163.9, 123.95, 73.96, 105.92, 81.95, 63.92, 89.94, 139.93, 105.92, 65.97, 97.93,
  ],
};
