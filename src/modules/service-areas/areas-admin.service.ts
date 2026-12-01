import { HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { ErrorCode } from '@/common/constants/error-codes';
import { AppException } from '@/common/exceptions/app.exception';
import { isPrismaKnownError } from '@/common/filters/prisma-error.mapper';
import { wibParts } from '@/common/utils/wib';
import { PrismaService } from '@/infrastructure/prisma/prisma.service';
import type { Prisma } from '@/infrastructure/prisma/generated/client';
import { AuditService } from '@/modules/audit/audit.service';
import { NotificationsService } from '@/modules/notifications/notifications.service';
import { hhmm, parseHhmm } from './area-hours';
import { AreaWaitlistService } from './area-waitlist.service';
import { ServiceAreasService } from './service-areas.service';

type Tx = Prisma.TransactionClient;

export interface GeoJsonPolygon {
  type: string;
  coordinates: unknown;
}

export interface AreaHoursInput {
  days: number[];
  open: string;
  close: string;
}

export interface AreaFeesInput {
  foodBase?: number | null;
  foodBaseKm?: number | null;
  foodPerKm?: number | null;
  parcelSmall?: number | null;
  parcelMedium?: number | null;
  parcelLarge?: number | null;
  parcelPerKgAbove3?: number | null;
}

export interface AreaInput {
  name?: string;
  city?: string;
  polygon?: GeoJsonPolygon;
  active?: boolean;
  services?: { food: boolean; parcel: boolean };
  needsCouriers?: boolean;
  hours?: AreaHoursInput[];
  fees?: AreaFeesInput;
}

/** Tumpang tindih < 1.000 m² dianggap berbagi garis batas (toleransi gambar peta). */
const OVERLAP_TOLERANCE_M2 = 1_000;

/**
 * Admin area layanan (A11/A11b/A11c, task.md Fase 10b): GeoJSON Polygon dari editor peta → validasi
 * (≥3 titik, tertutup, `ST_IsValid`), luas otomatis, tidak tumpang tindih dengan area aktif lain,
 * jam operasional & tarif khusus. Hapus hanya bila belum dipakai; selain itu nonaktifkan.
 */
@Injectable()
export class AreasAdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly areas: ServiceAreasService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    private readonly waitlist: AreaWaitlistService,
  ) {}

  /** "Tidak tumpang tindih dengan area lain" & luas — dicek sebelum disimpan (editor A11b). */
  async preview(polygon: GeoJsonPolygon, excludeId?: string) {
    const { geojson, points } = normalizePolygon(polygon);
    const analysis = await this.analyze(geojson, excludeId);
    return { ...analysis, points };
  }

  async list(status?: 'ACTIVE' | 'INACTIVE', now: Date = new Date()) {
    const [areas, couriers, orders] = await Promise.all([
      this.prisma.serviceArea.findMany({
        where: status ? { active: status === 'ACTIVE' } : {},
        include: { hours: true, fee: true },
        orderBy: [{ active: 'desc' }, { name: 'asc' }],
      }),
      this.areas.courierCounts(),
      this.ordersToday(now),
    ]);
    const all = await this.prisma.serviceArea.findMany({ select: { active: true, areaKm2: true } });
    const items = areas.map((a) => ({
      id: a.id,
      name: a.name,
      city: a.city,
      active: a.active,
      services: { food: a.servesFood, parcel: a.servesParcel },
      needsCouriers: a.needsCouriers,
      areaKm2: a.areaKm2,
      courierCount: couriers.get(a.id) ?? 0,
      ordersToday: orders.get(a.id) ?? 0,
      hours: a.hours.map(hoursView),
      hasCustomFees: !!a.fee,
    }));
    const top = [...items].filter((i) => i.active).sort((x, y) => y.ordersToday - x.ordersToday)[0];
    return {
      summary: {
        active: all.filter((a) => a.active).length,
        inactive: all.filter((a) => !a.active).length,
        activeKm2:
          Math.round(all.filter((a) => a.active).reduce((s, a) => s + (a.areaKm2 ?? 0), 0) * 10) /
          10,
        ordersToday: [...orders.values()].reduce((s, n) => s + n, 0),
        topArea: top && top.ordersToday > 0 ? top.name : null,
      },
      items,
    };
  }

  async detail(id: string, now: Date = new Date()) {
    const a = await this.prisma.serviceArea.findUnique({
      where: { id },
      include: { hours: true, fee: true },
    });
    if (!a) throw new NotFoundException();
    const [geo, couriers, orders] = await Promise.all([
      this.prisma.$queryRaw<{ geojson: string | null; points: number | null }[]>`
        SELECT ST_AsGeoJSON(polygon) AS geojson, ST_NPoints(polygon) - 1 AS points FROM service_areas WHERE id = ${id}`,
      this.areas.courierCounts(),
      this.ordersToday(now),
    ]);
    return {
      id: a.id,
      name: a.name,
      city: a.city,
      active: a.active,
      services: { food: a.servesFood, parcel: a.servesParcel },
      needsCouriers: a.needsCouriers,
      areaKm2: a.areaKm2,
      points: geo[0]?.points ?? 0,
      polygon: geo[0]?.geojson ? (JSON.parse(geo[0].geojson) as GeoJsonPolygon) : null,
      courierCount: couriers.get(a.id) ?? 0,
      ordersToday: orders.get(a.id) ?? 0,
      hours: a.hours.map(hoursView),
      fees: a.fee
        ? {
            foodBase: a.fee.foodBase,
            foodBaseKm: a.fee.foodBaseKm,
            foodPerKm: a.fee.foodPerKm,
            parcelSmall: a.fee.parcelSmall,
            parcelMedium: a.fee.parcelMedium,
            parcelLarge: a.fee.parcelLarge,
            parcelPerKgAbove3: a.fee.parcelPerKgAbove3,
          }
        : null,
      updatedAt: a.updatedAt,
    };
  }

  async create(adminId: string, dto: AreaInput) {
    if (!dto.name || !dto.city || !dto.polygon) {
      throw invalid('polygon', 'Nama, kota, dan batas area wajib diisi.');
    }
    const active = dto.active ?? false;
    const services = dto.services ?? { food: true, parcel: true };
    assertServices(active, services);
    const hours = (dto.hours ?? []).map(parseHours);
    const { geojson } = normalizePolygon(dto.polygon);
    const analysis = await this.analyze(geojson);
    if (active && analysis.overlaps.length) throw overlap(analysis.overlaps);

    const id = await this.write(async (tx) => {
      const created = await tx.serviceArea.create({
        data: {
          name: dto.name!,
          city: dto.city!,
          active: false, // poligon diisi dulu (constraint: area aktif wajib punya poligon)
          servesFood: services.food,
          servesParcel: services.parcel,
          needsCouriers: dto.needsCouriers ?? false,
          createdById: adminId,
        },
      });
      await this.setPolygon(tx, created.id, geojson);
      if (active)
        await tx.serviceArea.update({ where: { id: created.id }, data: { active: true } });
      if (hours.length)
        await tx.serviceAreaHours.createMany({
          data: hours.map((h) => ({ ...h, areaId: created.id })),
        });
      if (dto.fees) await tx.serviceAreaFee.create({ data: { areaId: created.id, ...dto.fees } });
      await this.audit.record(
        {
          actorId: adminId,
          action: 'area.create',
          entityType: 'service_area',
          entityId: created.id,
          after: { name: dto.name!, active, areaKm2: analysis.areaKm2, services },
        },
        tx,
      );
      return created.id;
    });
    await this.areas.invalidateCache();
    // Daftar tunggu 01d: setelah commit, di latar belakang (gagal kirim tidak menggagalkan admin).
    if (becameAvailable({ wasActive: false, active, polygonChanged: true }))
      this.waitlist.notifyAreaAvailableInBackground(id);
    return this.detail(id);
  }

  async update(adminId: string, id: string, dto: AreaInput) {
    const before = await this.detail(id);
    const active = dto.active ?? before.active;
    const services = dto.services ?? before.services;
    assertServices(active, services);
    const hours = dto.hours?.map(parseHours);
    const normalized = dto.polygon ? normalizePolygon(dto.polygon) : null;
    if (!normalized && !before.polygon && active)
      throw invalid('polygon', 'Gambar batas area dulu.');
    // Cek tumpang tindih bila area (akan) aktif dan poligon berubah atau baru diaktifkan.
    if (active && (normalized || !before.active)) {
      const geojson = normalized?.geojson ?? JSON.stringify(before.polygon);
      const analysis = await this.analyze(geojson, id);
      if (analysis.overlaps.length) throw overlap(analysis.overlaps);
    } else if (normalized) {
      await this.analyze(normalized.geojson, id); // tetap validasi bentuk
    }

    await this.write(async (tx) => {
      if (normalized) await this.setPolygon(tx, id, normalized.geojson);
      await tx.serviceArea.update({
        where: { id },
        data: {
          ...(dto.name && { name: dto.name }),
          ...(dto.city && { city: dto.city }),
          ...(dto.needsCouriers !== undefined && { needsCouriers: dto.needsCouriers }),
          servesFood: services.food,
          servesParcel: services.parcel,
          active,
        },
      });
      if (hours) {
        await tx.serviceAreaHours.deleteMany({ where: { areaId: id } });
        if (hours.length)
          await tx.serviceAreaHours.createMany({ data: hours.map((h) => ({ ...h, areaId: id })) });
      }
      if (dto.fees) {
        await tx.serviceAreaFee.upsert({
          where: { areaId: id },
          create: { areaId: id, ...dto.fees },
          update: dto.fees,
        });
      }
      await this.audit.record(
        {
          actorId: adminId,
          action: 'area.update',
          entityType: 'service_area',
          entityId: id,
          before: {
            name: before.name,
            active: before.active,
            services: before.services,
            areaKm2: before.areaKm2,
            hours: before.hours,
          },
          after: {
            name: dto.name ?? before.name,
            active,
            services,
            polygonChanged: !!normalized,
            hours: (dto.hours ?? null) as unknown as Prisma.InputJsonValue,
            fees: (dto.fees ?? null) as Prisma.InputJsonValue,
          },
        },
        tx,
      );
    });
    await this.areas.invalidateCache();
    // Phase 3: kurir dengan wilayah kerja ini diminta memilih wilayah lain.
    if (before.active && !active) await this.notifyCouriers(id, before.name);
    if (becameAvailable({ wasActive: before.active, active, polygonChanged: !!normalized }))
      this.waitlist.notifyAreaAvailableInBackground(id);
    return this.detail(id);
  }

  /** Hapus hanya bila belum ada pesanan/kiriman/kurir yang memakai area; selain itu nonaktifkan. */
  async remove(adminId: string, id: string): Promise<void> {
    const a = await this.prisma.serviceArea.findUnique({ where: { id } });
    if (!a) throw new NotFoundException();
    const [orders, parcels, couriers] = await Promise.all([
      this.prisma.order.count({ where: { areaId: id } }),
      this.prisma.parcel.count({ where: { areaId: id } }),
      this.prisma.courierWorkArea.count({ where: { areaId: id } }),
    ]);
    if (orders + parcels + couriers > 0) {
      throw new AppException(
        ErrorCode.AREA_IN_USE,
        'Area sudah dipakai pesanan atau kurir — nonaktifkan saja.',
        HttpStatus.CONFLICT,
        { orders, parcels, couriers },
      );
    }
    await this.write(async (tx) => {
      await tx.serviceArea.delete({ where: { id } });
      await this.audit.record(
        {
          actorId: adminId,
          action: 'area.delete',
          entityType: 'service_area',
          entityId: id,
          before: { name: a.name, active: a.active },
        },
        tx,
      );
    });
    await this.areas.invalidateCache();
  }

  // ───────────── Internal ─────────────

  private async analyze(geojson: string, excludeId?: string) {
    const [shape] = await this.prisma.$queryRaw<{ valid: boolean; reason: string; km2: number }[]>`
      SELECT ST_IsValid(g) AS valid, ST_IsValidReason(g) AS reason, ST_Area(g::geography) / 1e6 AS km2
      FROM (SELECT ST_SetSRID(ST_GeomFromGeoJSON(${geojson}), 4326) AS g) x`;
    if (!shape.valid)
      throw invalid(
        'polygon',
        `Batas area tidak valid (${shape.reason}). Pastikan garis tidak saling memotong.`,
      );
    const overlaps = await this.prisma.$queryRaw<{ name: string }[]>`
      SELECT name FROM service_areas
      WHERE active AND polygon IS NOT NULL AND id <> ${excludeId ?? ''}
        AND ST_Intersects(polygon, ST_SetSRID(ST_GeomFromGeoJSON(${geojson}), 4326))
        AND ST_Area(ST_Intersection(polygon, ST_SetSRID(ST_GeomFromGeoJSON(${geojson}), 4326))::geography) > ${OVERLAP_TOLERANCE_M2}
      ORDER BY name`;
    return {
      valid: true,
      areaKm2: Math.round(Number(shape.km2) * 100) / 100,
      overlaps: overlaps.map((o) => o.name),
    };
  }

  private async setPolygon(tx: Tx, id: string, geojson: string): Promise<void> {
    await tx.$executeRaw`
      UPDATE service_areas
      SET polygon = ST_SetSRID(ST_GeomFromGeoJSON(${geojson}), 4326),
          area_km2 = round((ST_Area(ST_SetSRID(ST_GeomFromGeoJSON(${geojson}), 4326)::geography) / 1e6)::numeric, 2)
      WHERE id = ${id}`;
  }

  private async write<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    try {
      return await this.prisma.$transaction(fn);
    } catch (err) {
      if (isPrismaKnownError(err) && err.code === 'P2002')
        throw invalid('name', 'Nama area sudah dipakai.');
      throw err;
    }
  }

  private async ordersToday(now: Date): Promise<Map<string, number>> {
    const from = new Date(wibParts(now).midnightMs);
    const rows = await this.prisma.$queryRaw<{ area_id: string; n: bigint }[]>`
      SELECT area_id, count(*) AS n FROM (
        SELECT area_id FROM orders WHERE created_at >= ${from} AND area_id IS NOT NULL
        UNION ALL
        SELECT area_id FROM parcels WHERE created_at >= ${from} AND area_id IS NOT NULL
      ) x GROUP BY area_id`;
    return new Map(rows.map((r) => [r.area_id, Number(r.n)]));
  }

  private async notifyCouriers(areaId: string, name: string): Promise<void> {
    const rows = await this.prisma.courierWorkArea.findMany({
      where: { areaId },
      select: { courierId: true },
    });
    for (const r of rows) {
      await this.notifications.notify(r.courierId, {
        category: 'SYSTEM',
        type: 'area.deactivated',
        title: 'Wilayah kerja dinonaktifkan',
        body: `${name} sedang tidak melayani pesanan. Pilih wilayah kerja lain agar tetap menerima order.`,
        data: { areaId },
      });
    }
  }
}

/** GeoJSON Polygon → string tertutup; tolak bila < 3 titik berbeda atau koordinat tidak masuk akal. */
export function normalizePolygon(polygon: GeoJsonPolygon): { geojson: string; points: number } {
  if (
    polygon?.type !== 'Polygon' ||
    !Array.isArray(polygon.coordinates) ||
    polygon.coordinates.length !== 1
  ) {
    throw invalid('polygon', 'Kirim GeoJSON Polygon dengan satu garis batas (tanpa lubang).');
  }
  const ring = polygon.coordinates[0] as unknown[];
  if (!Array.isArray(ring)) throw invalid('polygon', 'Format koordinat tidak valid.');
  const points: [number, number][] = [];
  for (const pos of ring) {
    if (!Array.isArray(pos) || pos.length < 2)
      throw invalid('polygon', 'Format koordinat tidak valid.');
    const [lng, lat] = pos as number[];
    if (
      typeof lng !== 'number' ||
      typeof lat !== 'number' ||
      Math.abs(lat) > 90 ||
      Math.abs(lng) > 180
    ) {
      throw invalid('polygon', 'Koordinat di luar jangkauan.');
    }
    const prev = points[points.length - 1];
    if (!prev || prev[0] !== lng || prev[1] !== lat) points.push([lng, lat]);
  }
  if (
    points.length > 1 &&
    points[0][0] === points[points.length - 1][0] &&
    points[0][1] === points[points.length - 1][1]
  ) {
    points.pop();
  }
  if (new Set(points.map((p) => p.join(','))).size < 3)
    throw invalid('polygon', 'Gambar minimal 3 titik di peta.');
  if (points.length > 500) throw invalid('polygon', 'Maksimal 500 titik.');
  return {
    geojson: JSON.stringify({ type: 'Polygon', coordinates: [[...points, points[0]]] }),
    points: points.length,
  };
}

/**
 * Area "baru tersedia" bagi daftar tunggu: aktif setelah disimpan DAN (sebelumnya nonaktif/baru
 * atau batasnya berubah). Perubahan lain (nama, jam, tarif) tidak memicu notifikasi.
 */
export function becameAvailable(s: {
  wasActive: boolean;
  active: boolean;
  polygonChanged: boolean;
}): boolean {
  return s.active && (!s.wasActive || s.polygonChanged);
}

function parseHours(h: AreaHoursInput) {
  const open = parseHhmm(h.open);
  const close = parseHhmm(h.close);
  const days = [...new Set(h.days)].sort();
  if (open === null || close === null) throw invalid('hours', 'Format jam HH:mm.');
  if (open >= close) throw invalid('hours', 'Jam buka harus sebelum jam tutup.');
  if (!days.length || days.some((d) => !Number.isInteger(d) || d < 1 || d > 7))
    throw invalid('hours', 'Hari 1 (Senin) – 7 (Minggu).');
  return { days, openMinute: open, closeMinute: close };
}

function hoursView(h: { days: number[]; openMinute: number; closeMinute: number }) {
  return { days: h.days, open: hhmm(h.openMinute), close: hhmm(h.closeMinute) };
}

function assertServices(active: boolean, services: { food: boolean; parcel: boolean }): void {
  if (active && !services.food && !services.parcel) {
    throw invalid('services', 'Area aktif harus melayani minimal satu layanan.');
  }
}

function overlap(names: string[]): AppException {
  return new AppException(
    ErrorCode.AREA_OVERLAP,
    `Batas area tumpang tindih dengan ${names.join(', ')}.`,
    HttpStatus.CONFLICT,
    {
      overlaps: names,
    },
  );
}

function invalid(field: string, message: string): AppException {
  return new AppException(
    ErrorCode.VALIDATION_ERROR,
    'Data yang dikirim tidak valid.',
    HttpStatus.BAD_REQUEST,
    [{ field, messages: [message] }],
  );
}
