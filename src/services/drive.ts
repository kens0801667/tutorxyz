import { AppConfig } from '../components/ApiKeySetupScreen';
import { logApiError } from './logger';
import { AUTO_MODEL } from './gemini';

export function getConfigFileName(): string {
  return localStorage.getItem('tutorxyz_config_filename') || 'tutorxyz_config.json';
}

export function setConfigFileName(name: string) {
  localStorage.setItem('tutorxyz_config_filename', name);
}

function buildFileNameQuery(fileName: string): string {
  const escaped = fileName.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  return encodeURIComponent(`name='${escaped}'`);
}

export async function getConfigFromDrive(accessToken: string): Promise<AppConfig | null> {
  try {
    const fileName = getConfigFileName();
    // 1. Find the file in appDataFolder
    const searchResponse = await fetch(`https://www.googleapis.com/drive/v3/files?spaces=appDataFolder&q=${buildFileNameQuery(fileName)}`, {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    });
    
    if (searchResponse.status === 401) throw new Error('UNAUTHORIZED');
    if (!searchResponse.ok) return null;

    const searchData = await searchResponse.json();
    
    if (!searchData.files || searchData.files.length === 0) {
      return null;
    }
    
    const fileId = searchData.files[0].id;
    
    // 2. Read the file content
    const fileResponse = await fetch(`https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`, {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    });
    
    if (fileResponse.status === 401) throw new Error('UNAUTHORIZED');
    if (!fileResponse.ok) return null;

    const config = await fileResponse.json();
    return {
      geminiApiKey: config.geminiApiKey || '',
      calendarName: config.calendarName || '',
      calendarNameLocked: config.calendarNameLocked,
      configFileName: fileName,
      teacherStyle: config.teacherStyle || 'enthusiastic',
      teacherVoice: config.teacherVoice,
      geminiModel: config.geminiModel || AUTO_MODEL,
      geminiLiveModel: config.geminiLiveModel || AUTO_MODEL,
      audioEngine: config.audioEngine || 'ai',
      googleDriveSyncEnabled: config.googleDriveSyncEnabled ?? true,
      googleCalendarSyncEnabled: config.googleCalendarSyncEnabled ?? true,
    };
  } catch (e) {
    if ((e as Error).message !== 'UNAUTHORIZED') {
      logApiError('Drive', 'getConfigFromDrive', e);
    }
    console.error("Error reading from Drive", e);
    throw e;
  }
}

export async function saveConfigToDrive(accessToken: string, config: AppConfig): Promise<boolean> {
  try {
    const fileName = config.configFileName;
    setConfigFileName(fileName);

    // 1. Check if file exists
    const searchResponse = await fetch(`https://www.googleapis.com/drive/v3/files?spaces=appDataFolder&q=${buildFileNameQuery(fileName)}`, {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    });

    if (searchResponse.status === 401) throw new Error('UNAUTHORIZED');
    if (!searchResponse.ok) {
      console.error("Failed to search config file", await searchResponse.text());
      return false;
    }

    const searchData = await searchResponse.json();
    const fileExists = searchData.files && searchData.files.length > 0;
    
    const fileContent = JSON.stringify({
      geminiApiKey: config.geminiApiKey,
      calendarName: config.calendarName,
      calendarNameLocked: Boolean(config.calendarNameLocked),
      teacherStyle: config.teacherStyle,
      teacherVoice: config.teacherVoice,
      geminiModel: config.geminiModel || AUTO_MODEL,
      geminiLiveModel: config.geminiLiveModel || AUTO_MODEL,
      audioEngine: config.audioEngine || 'ai',
      googleDriveSyncEnabled: config.googleDriveSyncEnabled ?? true,
      googleCalendarSyncEnabled: config.googleCalendarSyncEnabled ?? false,
    });
    
    let fileId = '';

    if (fileExists) {
      fileId = searchData.files[0].id;
    } else {
      // Create new file metadata
      const createMetaResponse = await fetch('https://www.googleapis.com/drive/v3/files', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          name: fileName,
          parents: ['appDataFolder']
        })
      });
      
      if (createMetaResponse.status === 401) throw new Error('UNAUTHORIZED');
      if (!createMetaResponse.ok) {

        console.error("Failed to create file metadata", await createMetaResponse.text());
        return false;
      }
      const metaData = await createMetaResponse.json();
      fileId = metaData.id;
    }

    // Upload content to the file
    const uploadResponse = await fetch(`https://www.googleapis.com/upload/drive/v3/files/${fileId}?uploadType=media`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json'
      },
      body: fileContent
    });
    
    if (uploadResponse.status === 401) throw new Error('UNAUTHORIZED');
    if (!uploadResponse.ok) {

      console.error("Failed to upload file content", await uploadResponse.text());
      return false;
    }
    
    return true;
  } catch (e) {
    if ((e as Error).message !== 'UNAUTHORIZED') {
      logApiError('Drive', 'saveConfigToDrive', e);
    }
    console.error("Error saving to Drive", e);
    throw e;
  }
}
