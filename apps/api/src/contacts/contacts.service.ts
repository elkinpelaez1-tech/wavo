import { Injectable, NotFoundException, ConflictException, InternalServerErrorException, BadRequestException } from '@nestjs/common';
import { SupabaseService } from '../supabase/supabase.service';
import { normalizePhone } from '../common/utils/phone.utils';

import { IsString, IsNotEmpty, IsOptional, IsArray, IsObject } from 'class-validator';

export class CreateContactDto {
  @IsString()
  @IsNotEmpty()
  name: string;

  @IsString()
  @IsNotEmpty()
  phone: string;

  @IsOptional()
  @IsArray()
  tags?: string[];

  @IsOptional()
  @IsObject()
  custom_fields?: Record<string, string>;
}


@Injectable()
export class ContactsService {
  constructor(private supabase: SupabaseService) { }

  async findAll(userId: string, page = 1, limit = 50, tag?: string, search?: string) {
    const from = (page - 1) * limit;
    let query = this.supabase.client
      .from('contacts')
      .select('*', { count: 'exact' })
      .eq('user_id', userId)
      .is('deleted_at', null)
      .eq('opted_out', false);

    if (tag && tag.trim()) {
      query = query.contains('tags', [tag.trim()]);
    }

    if (search && search.trim()) {
      const s = search.trim();
      query = query.or(`name.ilike.%${s}%,phone.ilike.%${s}%,phone_normalized.ilike.%${s}%`);
    }

    const { data, count, error } = await query
      .range(from, from + limit - 1)
      .order('created_at', { ascending: false });
    if (error) throw new Error(error.message);
    return { data, total: count, page, limit };
  }

  async getTags(userId: string): Promise<string[]> {
    const { data, error } = await this.supabase.client
      .from('contacts')
      .select('tags')
      .eq('user_id', userId)
      .is('deleted_at', null)
      .eq('opted_out', false);

    if (error) throw new Error(error.message);

    const tagSet = new Set<string>();
    (data || []).forEach((row: any) => {
      if (Array.isArray(row.tags)) {
        row.tags.forEach((t: string) => {
          const trimmed = typeof t === 'string' ? t.trim() : '';
          if (trimmed) tagSet.add(trimmed);
        });
      }
    });

    return Array.from(tagSet).sort((a, b) => a.localeCompare(b, 'es', { sensitivity: 'base' }));
  }

  async create(userId: string, dto: CreateContactDto, plan: string = 'free') {
    if (plan === 'free') {
      const { count } = await this.supabase.client
        .from('contacts')
        .select('*', { count: 'exact', head: true })
        .eq('user_id', userId)
        .is('deleted_at', null);
      
      if ((count || 0) >= 50) {
        throw new BadRequestException('Límite de 50 contactos alcanzado. Actualiza a PRO para agregar más.');
      }
    }
    try {
      console.log("[ContactsService] RAW DTO:", dto);
      const phoneNormalized = normalizePhone(dto?.phone);
      console.log("[ContactsService] Iniciando creación:", { userId, phoneNormalized, name: dto?.name });

      if (!phoneNormalized) {
        throw new Error(`El teléfono recibido ("${dto?.phone}") no es válido después de la normalización.`);
      }

      // Verificar si ya existe el contacto (activo o eliminado)
      const { data: existing, error: checkError } = await this.supabase.client
        .from('contacts')
        .select('id, deleted_at')
        .eq('user_id', userId)
        .eq('phone_normalized', phoneNormalized)
        .maybeSingle();

      if (checkError) {
        console.error("[ContactsService] Error al verificar duplicados:", checkError);
      }

      if (existing) {
        if (existing.deleted_at === null) {
          throw new ConflictException('Ya existe un contacto con este número');
        } else {
          console.log("[ContactsService] Reactivando contacto previamente eliminado:", existing.id);
          const { data: reactivated, error: reactivateError } = await this.supabase.client
            .from('contacts')
            .update({
              name: dto.name,
              phone: dto.phone,
              deleted_at: null,
              opted_out: false,
              tags: dto.tags || [],
              custom_fields: dto.custom_fields || {},
            })
            .eq('id', existing.id)
            .select()
            .single();

          if (reactivateError) {
            throw new Error(`DB Error (Reactivate): ${reactivateError.message}`);
          }
          return reactivated;
        }
      }

      const { data, error } = await this.supabase.client
        .from('contacts')
        .insert({
          name: dto.name,
          phone: dto.phone,
          phone_normalized: phoneNormalized,
          user_id: userId,
          tags: dto.tags || [],
          custom_fields: dto.custom_fields || {},
        })
        .select()
        .single();

      if (error) {
        console.error("[ContactsService] Error de Supabase al insertar:", error);
        throw new Error(`DB Error: ${error.message} - Code: ${error.code} - Hint: ${error.hint}`);
      }

      return data;
    } catch (err: any) {
      console.error("[ContactsService] Error capturado en create:", err);
      if (err instanceof ConflictException) throw err;
      throw new InternalServerErrorException(err.message || 'Error desconocido en el servidor');
    }
  }

  async importBulk(userId: string, contacts: CreateContactDto[], plan: string = 'free') {
    try {
      if (plan === 'free') {
        const { count } = await this.supabase.client
          .from('contacts')
          .select('*', { count: 'exact', head: true })
          .eq('user_id', userId)
          .is('deleted_at', null);
        
        const available = 50 - (count || 0);
        if (available <= 0) {
          throw new BadRequestException('Límite de 50 contactos alcanzado. Actualiza a PRO.');
        }
        if (contacts.length > available) {
          throw new BadRequestException(`Solo puedes importar ${available} contactos más en el plan FREE.`);
        }
      }

      const rowsMap = new Map<string, any>();

      contacts.forEach((c) => {
        const phone_normalized = normalizePhone(c.phone);
        if (!phone_normalized || !c.name) return;

        // Deduplicar etiquetas (sin distinguir mayúsculas/minúsculas) conservando el orden
        const seenTags = new Set<string>();
        const cleanTags: string[] = [];
        if (Array.isArray(c.tags)) {
          c.tags.forEach((t) => {
            if (typeof t !== 'string') return;
            const trimmed = t.trim();
            if (!trimmed) return;
            const key = trimmed.toLowerCase();
            if (!seenTags.has(key)) {
              seenTags.add(key);
              cleanTags.push(trimmed);
            }
          });
        }

        // El último en aparecer en la lista sobreescribe a los anteriores (deduplicación interna del CSV)
        rowsMap.set(phone_normalized, {
          name: String(c.name).trim(),
          phone: String(c.phone).trim(),
          phone_normalized,
          user_id: userId,
          tags: cleanTags,
          custom_fields: c.custom_fields || {},
        });
      });

      const rows = Array.from(rowsMap.values());

      if (rows.length === 0) return { imported: 0, skipped: 0 };

      console.log(`[ContactsService] Insertando hasta ${rows.length} filas únicas sin sobrescribir contactos existentes (de ${contacts.length} recibidas)`);
      const { data, error } = await this.supabase.client
        .from('contacts')
        .upsert(rows, { onConflict: 'user_id,phone_normalized', ignoreDuplicates: true })
        .select();

      if (error) {
        console.error("[ContactsService] Error de Supabase en importBulk:", error);
        throw new Error(error.message);
      }

      const imported = data?.length ?? 0;
      const skipped = Math.max(0, rows.length - imported);
      return { imported, skipped };
    } catch (err: any) {
      console.error("[ContactsService] Excepción en importBulk:", err);
      if (err instanceof BadRequestException) throw err;
      throw new InternalServerErrorException(err.message || 'Error inesperado al importar contactos');
    }
  }

  async update(id: string, userId: string, dto: Partial<CreateContactDto>) {
    const updateData: any = { ...dto };
    if (dto.phone) {
      updateData.phone_normalized = normalizePhone(dto.phone);
    }

    const { data, error } = await this.supabase.client
      .from('contacts')
      .update(updateData)
      .eq('id', id)
      .eq('user_id', userId)
      .select()
      .single();
    if (error || !data) throw new NotFoundException();
    return data;
  }

  async remove(id: string, userId: string) {
    const { error } = await this.supabase.client
      .from('contacts')
      .update({ deleted_at: new Date().toISOString() })
      .eq('id', id)
      .eq('user_id', userId);

    if (error) throw new Error(error.message);
    return { deleted: true };
  }

  async removeBulk(ids: string[], userId: string) {
    if (!ids || ids.length === 0) return { deleted_count: 0 };

    const { data, error } = await this.supabase.client
      .from('contacts')
      .update({ deleted_at: new Date().toISOString() })
      .in('id', ids)
      .eq('user_id', userId)
      .is('deleted_at', null)
      .select('id');

    if (error) throw new Error(error.message);
    return { deleted_count: data?.length || 0 };
  }
}
