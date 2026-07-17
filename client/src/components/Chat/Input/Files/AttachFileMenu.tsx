import React, { useRef, useState, useMemo, useCallback } from 'react';
import { useRecoilState } from 'recoil';
import * as Ariakit from '@ariakit/react';
import {
  FileUpload,
  TooltipAnchor,
  DropdownPopup,
  AttachmentIcon,
  SharePointIcon,
} from '@librechat/client';
import {
  FileSearch,
  ImageUpIcon,
  FileUpIcon,
  FileType2Icon,
  FileImageIcon,
  TerminalSquareIcon,
} from 'lucide-react';
import {
  Providers,
  EToolResources,
  EModelEndpoint,
  mergeFileConfig,
  supportedMimeTypes,
  getConfiguredMimeAccept,
  bedrockDocumentMimeTypes,
  defaultAgentCapabilities,
  bedrockDocumentExtensions,
  isDocumentSupportedProvider,
} from 'librechat-data-provider';
import type {
  TConversation,
  EndpointFileConfig,
  MimeUploadCapability,
} from 'librechat-data-provider';
import type { ExtendedFile, FileSetter } from '~/common';
import {
  useAgentToolPermissions,
  useAgentCapabilities,
  useGetAgentsConfig,
  useFileHandlingNoChatContext,
  useLocalize,
} from '~/hooks';
import { useSharePointFileHandlingNoChatContext } from '~/hooks/Files/useSharePointFileHandling';
import { useShortcutAriaKey, useShortcutHint } from '~/hooks/useKeyboardShortcuts';
import { useGetFileConfig, useGetStartupConfig } from '~/data-provider';
import { SharePointPickerDialog } from '~/components/SharePoint';
import { cn, AUTO_UPLOAD_RESOURCE } from '~/utils';
import { ephemeralAgentByConvoId } from '~/store';
import { MenuItemProps } from '~/common';

type FileUploadType =
  | 'image'
  | 'document'
  | 'image_document'
  | 'image_document_extended'
  | 'image_document_video_audio';

/** What each provider upload path can actually send, used to scope the picker filter to selectable files. */
const fileTypeCapabilities: Record<FileUploadType, MimeUploadCapability> = {
  image: { categories: ['image'] },
  document: { categories: ['document'] },
  image_document: {
    categories: ['image', 'document'],
    documentMimeTypes: ['application/pdf'],
  },
  image_document_extended: {
    categories: ['image', 'document'],
    documentMimeTypes: bedrockDocumentMimeTypes,
  },
  /** Google/Vertex/OpenRouter media path: documents are limited to PDF (see isProviderAttachType). */
  image_document_video_audio: {
    categories: ['image', 'document', 'audio', 'video'],
    documentMimeTypes: ['application/pdf'],
  },
};

const defaultAccept: Record<FileUploadType, string> = {
  image: 'image/*,.heif,.heic',
  document: '.pdf,application/pdf',
  image_document: 'image/*,.heif,.heic,.pdf,application/pdf',
  image_document_extended: `image/*,.heif,.heic,${bedrockDocumentExtensions}`,
  image_document_video_audio: 'image/*,.heif,.heic,.pdf,application/pdf,video/*,audio/*',
};

const mergeAcceptTokens = (...values: string[]): string => {
  if (values.some((value) => value === '')) {
    return '';
  }
  const tokens = new Set<string>();
  values.forEach((value) =>
    value
      .split(',')
      .filter(Boolean)
      .forEach((token) => tokens.add(token)),
  );
  return Array.from(tokens).join(',');
};

interface AttachFileMenuProps {
  agentId?: string | null;
  endpoint?: string | null;
  disabled?: boolean | null;
  conversationId: string;
  endpointType?: EModelEndpoint | string;
  endpointFileConfig?: EndpointFileConfig;
  useResponsesApi?: boolean;
  files: Map<string, ExtendedFile>;
  setFiles: FileSetter;
  setFilesLoading: React.Dispatch<React.SetStateAction<boolean>>;
  conversation: TConversation | null;
}

const AttachFileMenu = ({
  agentId,
  endpoint,
  disabled,
  endpointType,
  conversationId,
  endpointFileConfig,
  useResponsesApi,
  files,
  setFiles,
  setFilesLoading,
  conversation,
}: AttachFileMenuProps) => {
  const localize = useLocalize();
  const isUploadDisabled = disabled ?? false;
  const inputRef = useRef<HTMLInputElement>(null);
  const [isPopoverActive, setIsPopoverActive] = useState(false);
  const uploadFileTooltip = useShortcutHint('uploadFile', localize('com_sidepanel_attach_files'));
  const uploadFileAriaKey = useShortcutAriaKey('uploadFile');
  const [ephemeralAgent, setEphemeralAgent] = useRecoilState(
    ephemeralAgentByConvoId(conversationId),
  );
  const localToolResourceRef = useRef<EToolResources | typeof AUTO_UPLOAD_RESOURCE | undefined>();
  const sharePointToolResourceRef = useRef<EToolResources | undefined>();
  const { agentsConfig } = useGetAgentsConfig();
  const { data: startupConfig } = useGetStartupConfig();
  const { data: fileConfig = null } = useGetFileConfig({
    select: (data) => mergeFileConfig(data),
  });
  const sharePointEnabled = startupConfig?.sharePointFilePickerEnabled;

  const [isSharePointDialogOpen, setIsSharePointDialogOpen] = useState(false);

  /** TODO: Ephemeral Agent Capabilities
   * Allow defining agent capabilities on a per-endpoint basis
   * Use definition for agents endpoint for ephemeral agents
   * */
  const capabilities = useAgentCapabilities(agentsConfig?.capabilities ?? defaultAgentCapabilities);

  const { fileSearchAllowedByAgent, codeAllowedByAgent, provider } = useAgentToolPermissions(
    agentId,
    ephemeralAgent,
  );

  let currentProvider = provider || endpoint;
  if (currentProvider?.toLowerCase() === Providers.OPENROUTER) {
    currentProvider = Providers.OPENROUTER;
  }
  const isAzureWithResponsesApi =
    (currentProvider === EModelEndpoint.azureOpenAI ||
      endpointType === EModelEndpoint.azureOpenAI) &&
    useResponsesApi === true;

  const resolveProviderFileType = (): FileUploadType => {
    if (currentProvider === Providers.GOOGLE || currentProvider === Providers.OPENROUTER) {
      return 'image_document_video_audio';
    }
    if (currentProvider === Providers.BEDROCK || endpointType === EModelEndpoint.bedrock) {
      return 'image_document_extended';
    }
    if (
      isDocumentSupportedProvider(endpointType) ||
      isDocumentSupportedProvider(currentProvider) ||
      isAzureWithResponsesApi
    ) {
      return 'image_document';
    }
    return 'image';
  };

  const getProviderAccept = useCallback(
    (fileType: FileUploadType): string => {
      const configuredMimeTypes = endpointFileConfig?.supportedMimeTypes;
      const configuredAccept = getConfiguredMimeAccept(
        configuredMimeTypes,
        fileTypeCapabilities[fileType],
      );
      if (configuredAccept !== undefined) {
        return configuredAccept;
      }
      if (configuredMimeTypes == null || configuredMimeTypes === supportedMimeTypes) {
        return defaultAccept[fileType];
      }
      return '';
    },
    [endpointFileConfig?.supportedMimeTypes],
  );

  const providerFileType = resolveProviderFileType();
  const providerAccept = getProviderAccept(providerFileType);
  const contextTypes = [
    ...(fileConfig?.text?.supportedMimeTypes ?? []),
    ...(fileConfig?.ocr?.supportedMimeTypes ?? []),
    ...(fileConfig?.stt?.supportedMimeTypes ?? []),
  ];
  const hasContextMimeTypes = contextTypes.length > 0;
  const contextAccept =
    capabilities.contextEnabled && hasContextMimeTypes
      ? getConfiguredMimeAccept(contextTypes, { categories: ['image', 'document', 'audio'] })
      : undefined;
  const autoAccept =
    capabilities.contextEnabled && hasContextMimeTypes
      ? mergeAcceptTokens(providerAccept, contextAccept ?? '')
      : providerAccept;

  const { handleFileChange } = useFileHandlingNoChatContext(
    {
      autoRouteContext: {
        provider: provider || endpoint,
        endpointType,
        endpointSupportedMimeTypes: endpointFileConfig?.supportedMimeTypes,
        useResponsesApi,
        contextEnabled: capabilities.contextEnabled,
      },
      endpointFileConfigOverride: endpointFileConfig,
    },
    { files, setFiles, setFilesLoading, conversation },
  );
  const { handleSharePointFiles, isProcessing, downloadProgress } =
    useSharePointFileHandlingNoChatContext(
      { toolResource: sharePointToolResourceRef.current },
      { files, setFiles, setFilesLoading, conversation },
    );

  const handleUploadClick = useCallback(
    (fileType?: FileUploadType, acceptOverride?: string) => {
      if (!inputRef.current) {
        return;
      }
      inputRef.current.value = '';
      inputRef.current.accept = acceptOverride ?? (fileType ? getProviderAccept(fileType) : '');
      inputRef.current.click();
      inputRef.current.accept = '';
    },
    [getProviderAccept],
  );

  const dropdownItems = useMemo(() => {
    const setLocalToolResource = (value: EToolResources) => {
      localToolResourceRef.current = value;
    };
    const setSharePointToolResource = (value: EToolResources | undefined) => {
      sharePointToolResourceRef.current = value;
    };

    const createExplicitToolItems = (
      onAction: (fileType?: FileUploadType) => void,
      setToolResource: (value: EToolResources) => void,
    ): MenuItemProps[] => {
      const items: MenuItemProps[] = [];
      if (capabilities.fileSearchEnabled && fileSearchAllowedByAgent) {
        items.push({
          label: localize('com_ui_upload_file_search'),
          onClick: () => {
            setToolResource(EToolResources.file_search);
            setEphemeralAgent((prev) => ({
              ...prev,
              [EToolResources.file_search]: true,
            }));
            onAction();
          },
          icon: <FileSearch className="icon-md" />,
        });
      }
      if (capabilities.codeEnabled && codeAllowedByAgent) {
        items.push({
          label: localize('com_ui_upload_code_environment'),
          onClick: () => {
            setToolResource(EToolResources.execute_code);
            setEphemeralAgent((prev) => ({
              ...prev,
              [EToolResources.execute_code]: true,
            }));
            onAction();
          },
          icon: <TerminalSquareIcon className="icon-md" />,
        });
      }
      return items;
    };

    const createMenuItems = (onAction: (fileType?: FileUploadType) => void) => {
      const items: MenuItemProps[] = [];

      if (
        isDocumentSupportedProvider(endpointType) ||
        isDocumentSupportedProvider(currentProvider) ||
        isAzureWithResponsesApi
      ) {
        items.push({
          label: localize('com_ui_upload_provider'),
          onClick: () => {
            setSharePointToolResource(undefined);
            onAction(providerFileType);
          },
          icon: <FileImageIcon className="icon-md" />,
        });
      } else {
        items.push({
          label: localize('com_ui_upload_image_input'),
          onClick: () => {
            setSharePointToolResource(undefined);
            onAction('image');
          },
          icon: <ImageUpIcon className="icon-md" />,
        });
      }

      if (capabilities.contextEnabled) {
        items.push({
          label: localize('com_ui_upload_ocr_text'),
          onClick: () => {
            setSharePointToolResource(EToolResources.context);
            onAction();
          },
          icon: <FileType2Icon className="icon-md" />,
        });
      }

      return [...items, ...createExplicitToolItems(onAction, setSharePointToolResource)];
    };

    const localItems: MenuItemProps[] = [
      {
        label: localize('com_ui_upload_files'),
        onClick: () => {
          localToolResourceRef.current = AUTO_UPLOAD_RESOURCE;
          handleUploadClick(providerFileType, autoAccept);
        },
        icon: <FileUpIcon className="icon-md" />,
      },
      ...createExplicitToolItems(handleUploadClick, setLocalToolResource),
    ];

    if (sharePointEnabled) {
      const sharePointItems = createMenuItems(() => {
        setIsSharePointDialogOpen(true);
        // Note: toolResource will be set by the specific item clicked
      });
      localItems.push({
        label: localize('com_files_upload_sharepoint'),
        onClick: () => {},
        icon: <SharePointIcon className="icon-md" />,
        subItems: sharePointItems,
      });
      return localItems;
    }

    return localItems;
  }, [
    localize,
    endpointType,
    capabilities,
    handleUploadClick,
    setEphemeralAgent,
    sharePointEnabled,
    codeAllowedByAgent,
    fileSearchAllowedByAgent,
    setIsSharePointDialogOpen,
    currentProvider,
    isAzureWithResponsesApi,
    providerFileType,
    autoAccept,
  ]);

  const menuTrigger = (
    <TooltipAnchor
      render={
        <Ariakit.MenuButton
          disabled={isUploadDisabled}
          id="attach-file-menu-button"
          aria-label="Attach File Options"
          aria-keyshortcuts={uploadFileAriaKey}
          className={cn(
            'flex size-9 items-center justify-center rounded-full p-1 hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-opacity-50',
            isPopoverActive && 'bg-surface-hover',
          )}
        >
          <div className="flex w-full items-center justify-center gap-2">
            <AttachmentIcon />
          </div>
        </Ariakit.MenuButton>
      }
      id="attach-file-menu-button"
      description={uploadFileTooltip}
      disabled={isUploadDisabled}
    />
  );
  const handleSharePointFilesSelected = async (sharePointFiles: any[]) => {
    try {
      await handleSharePointFiles(sharePointFiles);
      setIsSharePointDialogOpen(false);
    } catch (error) {
      console.error('SharePoint file processing error:', error);
    }
  };

  return (
    <>
      <FileUpload
        ref={inputRef}
        handleFileChange={(e) => {
          handleFileChange(e, localToolResourceRef.current);
          localToolResourceRef.current = undefined;
        }}
      >
        <DropdownPopup
          menuId="attach-file-menu"
          className="overflow-visible"
          isOpen={isPopoverActive}
          setIsOpen={setIsPopoverActive}
          modal={true}
          unmountOnHide={true}
          trigger={menuTrigger}
          items={dropdownItems}
          iconClassName="mr-0"
        />
      </FileUpload>
      <SharePointPickerDialog
        isOpen={isSharePointDialogOpen}
        onOpenChange={setIsSharePointDialogOpen}
        onFilesSelected={handleSharePointFilesSelected}
        isDownloading={isProcessing}
        downloadProgress={downloadProgress}
        maxSelectionCount={endpointFileConfig?.fileLimit}
      />
    </>
  );
};

export default React.memo(AttachFileMenu);
