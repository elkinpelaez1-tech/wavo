import { Test, TestingModule } from '@nestjs/testing';
import { ContactsService } from './contacts.service';
import { SupabaseService } from '../supabase/supabase.service';

describe('ContactsService', () => {
  let service: ContactsService;
  let supabaseClientMock: any;

  beforeEach(async () => {
    supabaseClientMock = {
      from: jest.fn().mockReturnThis(),
      select: jest.fn().mockReturnThis(),
      eq: jest.fn().mockReturnThis(),
      is: jest.fn().mockReturnThis(),
      contains: jest.fn().mockReturnThis(),
      range: jest.fn().mockReturnThis(),
      order: jest.fn().mockReturnThis(),
      maybeSingle: jest.fn().mockImplementation(() => Promise.resolve({ data: null, error: null })),
      insert: jest.fn().mockReturnThis(),
      single: jest.fn().mockImplementation(() => Promise.resolve({ data: null, error: null })),
      update: jest.fn().mockReturnThis(),
      upsert: jest.fn().mockReturnThis(),
    };

    const supabaseServiceMock = {
      client: supabaseClientMock,
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ContactsService,
        { provide: SupabaseService, useValue: supabaseServiceMock },
      ],
    }).compile();

    service = module.get<ContactsService>(ContactsService);
  });

  describe('findAll', () => {
    it('should query contacts for the user without tag filter when tag is omitted', async () => {
      const mockContacts = [
        { id: 'c1', name: 'Juan', phone: '573001111111', tags: ['Docentes'] },
        { id: 'c2', name: 'Maria', phone: '573002222222', tags: ['Cliente'] },
      ];

      supabaseClientMock.order.mockResolvedValueOnce({
        data: mockContacts,
        count: 2,
        error: null,
      });

      const result = await service.findAll('user-1', 1, 50);

      expect(supabaseClientMock.from).toHaveBeenCalledWith('contacts');
      expect(supabaseClientMock.eq).toHaveBeenCalledWith('user_id', 'user-1');
      expect(supabaseClientMock.is).toHaveBeenCalledWith('deleted_at', null);
      expect(supabaseClientMock.eq).toHaveBeenCalledWith('opted_out', false);
      expect(supabaseClientMock.contains).not.toHaveBeenCalled();
      expect(result).toEqual({ data: mockContacts, total: 2, page: 1, limit: 50 });
    });

    it('should apply .contains("tags", [tag]) when tag is provided', async () => {
      const mockContacts = [
        { id: 'c1', name: 'Juan', phone: '573001111111', tags: ['Docentes'] },
      ];

      supabaseClientMock.order.mockResolvedValueOnce({
        data: mockContacts,
        count: 1,
        error: null,
      });

      const result = await service.findAll('user-1', 1, 50, 'Docentes');

      expect(supabaseClientMock.from).toHaveBeenCalledWith('contacts');
      expect(supabaseClientMock.eq).toHaveBeenCalledWith('user_id', 'user-1');
      expect(supabaseClientMock.contains).toHaveBeenCalledWith('tags', ['Docentes']);
      expect(result).toEqual({ data: mockContacts, total: 1, page: 1, limit: 50 });
    });

    it('should apply .or() when search is provided', async () => {
      const mockContacts = [
        { id: 'c1', name: 'Stefany', phone: '573184370000', tags: [] },
      ];

      supabaseClientMock.or = jest.fn().mockReturnThis();
      supabaseClientMock.order.mockResolvedValueOnce({
        data: mockContacts,
        count: 1,
        error: null,
      });

      const result = await service.findAll('user-1', 1, 50, undefined, 'Stefany');

      expect(supabaseClientMock.from).toHaveBeenCalledWith('contacts');
      expect(supabaseClientMock.or).toHaveBeenCalledWith(
        'name.ilike.%Stefany%,phone.ilike.%Stefany%,phone_normalized.ilike.%Stefany%',
      );
      expect(result).toEqual({ data: mockContacts, total: 1, page: 1, limit: 50 });
    });

    it('should return contacts with multiple tags and contacts without tags intact', async () => {
      const mockContacts = [
        { id: 'c1', name: 'Ana', phone: '573001111111', tags: ['VIP', 'Chile', 'Pasantia 2023'] },
        { id: 'c2', name: 'Luis', phone: '573002222222', tags: [] },
        { id: 'c3', name: 'Sofia', phone: '573003333333', tags: null },
      ];

      supabaseClientMock.order.mockResolvedValueOnce({
        data: mockContacts,
        count: 3,
        error: null,
      });

      const result = await service.findAll('user-1', 1, 50);

      expect(supabaseClientMock.select).toHaveBeenCalledWith('*', { count: 'exact' });
      expect(result.data).toHaveLength(3);
      expect(result.data[0].tags).toEqual(['VIP', 'Chile', 'Pasantia 2023']);
      expect(result.data[1].tags).toEqual([]);
      expect(result.data[2].tags).toBeNull();
    });
  });

  describe('getTags', () => {
    it('should return distinct sorted tags for the user', async () => {
      supabaseClientMock.eq.mockReturnValueOnce({
        is: jest.fn().mockReturnValueOnce({
          eq: jest.fn().mockResolvedValueOnce({
            data: [
              { tags: ['Docentes', 'VIP'] },
              { tags: ['Cliente', 'docentes'] },
              { tags: ['Docentes'] },
              { tags: null },
            ],
            error: null,
          }),
        }),
      });

      const tags = await service.getTags('user-1');

      expect(supabaseClientMock.from).toHaveBeenCalledWith('contacts');
      expect(supabaseClientMock.select).toHaveBeenCalledWith('tags');
      expect(tags).toEqual(['Cliente', 'Docentes', 'docentes', 'VIP'].sort((a, b) => a.localeCompare(b, 'es', { sensitivity: 'base' })));
    });
  });

  describe('remove and removeBulk (Soft Delete)', () => {
    it('1. should soft delete a single contact setting deleted_at matching id and user_id', async () => {
      supabaseClientMock.update.mockReturnValueOnce({
        eq: jest.fn().mockReturnValueOnce({
          eq: jest.fn().mockResolvedValueOnce({
            data: null,
            error: null,
          }),
        }),
      });

      const result = await service.remove('c-1', 'user-1');

      expect(supabaseClientMock.from).toHaveBeenCalledWith('contacts');
      expect(supabaseClientMock.update).toHaveBeenCalledWith(
        expect.objectContaining({
          deleted_at: expect.any(String),
        }),
      );
      expect(result).toEqual({ deleted: true });
    });

    it('2. should soft delete multiple contacts in bulk scoped to user_id', async () => {
      supabaseClientMock.update.mockReturnValueOnce({
        in: jest.fn().mockReturnValueOnce({
          eq: jest.fn().mockReturnValueOnce({
            is: jest.fn().mockReturnValueOnce({
              select: jest.fn().mockResolvedValueOnce({
                data: [{ id: 'c-1' }, { id: 'c-2' }],
                error: null,
              }),
            }),
          }),
        }),
      });

      const result = await service.removeBulk(['c-1', 'c-2'], 'user-1');

      expect(supabaseClientMock.from).toHaveBeenCalledWith('contacts');
      expect(supabaseClientMock.update).toHaveBeenCalledWith(
        expect.objectContaining({
          deleted_at: expect.any(String),
        }),
      );
      expect(result).toEqual({ deleted_count: 2 });
    });

    it('3. should return 0 if empty array is passed to removeBulk', async () => {
      const result = await service.removeBulk([], 'user-1');
      expect(result).toEqual({ deleted_count: 0 });
    });
  });

  describe('importBulk', () => {
    it('should insert new contacts with deduplicated tags and ignore duplicates so existing contacts are never modified', async () => {
      supabaseClientMock.upsert.mockReturnValueOnce({
        select: jest.fn().mockResolvedValueOnce({
          data: [{ id: 'new-1' }],
          error: null,
        }),
      });

      const result = await service.importBulk(
        'user-1',
        [
          { name: 'Ana', phone: '+573001112233', tags: ['VIP', 'Barranquilla', 'vip', '  '] },
          { name: 'Existente', phone: '+573009998877', tags: ['Barranquilla'] },
        ],
        'pro',
      );

      expect(supabaseClientMock.from).toHaveBeenCalledWith('contacts');
      expect(supabaseClientMock.upsert).toHaveBeenCalledWith(
        [
          expect.objectContaining({
            name: 'Ana',
            phone: '+573001112233',
            user_id: 'user-1',
            tags: ['VIP', 'Barranquilla'],
          }),
          expect.objectContaining({
            name: 'Existente',
            phone: '+573009998877',
            user_id: 'user-1',
            tags: ['Barranquilla'],
          }),
        ],
        { onConflict: 'user_id,phone_normalized', ignoreDuplicates: true },
      );
      expect(result).toEqual({ imported: 1, skipped: 1 });
    });

    it('should allow importing contacts without tags when no general tag is assigned', async () => {
      supabaseClientMock.upsert.mockReturnValueOnce({
        select: jest.fn().mockResolvedValueOnce({
          data: [{ id: 'new-2' }],
          error: null,
        }),
      });

      const result = await service.importBulk(
        'user-1',
        [{ name: 'Carlos', phone: '+573005556677', tags: [] }],
        'pro',
      );

      expect(supabaseClientMock.upsert).toHaveBeenCalledWith(
        [
          expect.objectContaining({
            name: 'Carlos',
            tags: [],
          }),
        ],
        { onConflict: 'user_id,phone_normalized', ignoreDuplicates: true },
      );
      expect(result).toEqual({ imported: 1, skipped: 0 });
    });
  });
});
