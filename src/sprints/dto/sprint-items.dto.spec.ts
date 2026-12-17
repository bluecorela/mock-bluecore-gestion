import { BadRequestException, ValidationPipe } from '@nestjs/common';
import {
  CreateSprintUserStoryDto,
  UpdateSprintUserStoryDto,
} from './sprint-items.dto';

describe('UpdateSprintUserStoryDto', () => {
  const pipe = new ValidationPipe({ transform: true, whitelist: true });
  const metadata = {
    type: 'body' as const,
    metatype: UpdateSprintUserStoryDto,
  };

  it('rechaza code null con 400', async () => {
    const request = pipe.transform({ code: null }, metadata);
    await expect(request).rejects.toBeInstanceOf(BadRequestException);
    await expect(request).rejects.toMatchObject({ status: 400 });
  });

  it.each([{}, { code: 'HU-1' }, { name: 'Nombre actualizado' }])(
    'acepta un código omitido o válido: %j',
    async (body) => {
      await expect(pipe.transform(body, metadata)).resolves.toEqual(body);
    },
  );
});

describe('referencia externa desde la web', () => {
  const pipe = new ValidationPipe({
    transform: true,
    whitelist: true,
    forbidNonWhitelisted: true,
  });
  it.each([CreateSprintUserStoryDto, UpdateSprintUserStoryDto])(
    '%p rechaza externalSource y externalKey',
    async (metatype) => {
      await expect(
        pipe.transform(
          {
            name: 'HU web',
            externalSource: 'azure',
            externalKey: 'HT-13',
          },
          { type: 'body', metatype },
        ),
      ).rejects.toMatchObject({
        status: 400,
        response: {
          message: expect.arrayContaining([
            'property externalSource should not exist',
            'property externalKey should not exist',
          ]),
        },
      });
    },
  );
});
