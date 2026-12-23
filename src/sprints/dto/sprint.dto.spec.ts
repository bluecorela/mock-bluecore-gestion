import { ValidationPipe } from '@nestjs/common';
import {
  CreateSprintDto,
  PreviewSprintDto,
  UpdateSprintDto,
} from './sprint.dto';
const pipe = new ValidationPipe({
  transform: true,
  whitelist: true,
  forbidNonWhitelisted: true,
});
const base = {
  projectId: '11111111-1111-4111-8111-111111111111',
  startDate: '2026-11-01',
  endDate: '2026-11-10',
};
describe('Sprint DTO', () => {
  describe.each([CreateSprintDto, PreviewSprintDto, UpdateSprintDto])(
    '%p',
    (metatype) => {
      it.each([0, -1, 1.5, '2', null, 100000])(
        'rechaza displayNumber %p',
        async (displayNumber) => {
          await expect(
            pipe.transform(
              { ...base, displayNumber },
              { type: 'body', metatype },
            ),
          ).rejects.toThrow();
        },
      );

      it('acepta la N máxima y el name legado', async () => {
        await expect(
          pipe.transform(
            { ...base, displayNumber: 99999, name: 'Legado' },
            { type: 'body', metatype },
          ),
        ).resolves.toMatchObject({ displayNumber: 99999, name: 'Legado' });
      });
    },
  );

  it.each([0, undefined])('accepts count %s', async (userStoryCount) => {
    await expect(
      pipe.transform(
        { ...base, userStoryCount },
        { type: 'body', metatype: CreateSprintDto },
      ),
    ).resolves.toBeInstanceOf(CreateSprintDto);
  });
  it('rejects 201', async () => {
    await expect(
      pipe.transform(
        { ...base, userStoryCount: 201 },
        { type: 'body', metatype: CreateSprintDto },
      ),
    ).rejects.toThrow();
  });
  it.each([
    { stories: [{ name: 'Historia', storyPoints: 0 }] },
    { confirmationToken: 'token' },
  ])('rejects creation fields on update %j', async (input) => {
    await expect(
      pipe.transform(input, { type: 'body', metatype: UpdateSprintDto }),
    ).rejects.toThrow();
  });
});
